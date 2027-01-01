from __future__ import annotations

import asyncio
import hashlib
import logging
import operator
import os
import re
import time
from collections.abc import Awaitable, Sequence
from dataclasses import dataclass, field
from typing import Any

import aiohttp
import requests
from huggingface_hub import snapshot_download
from langchain_classic.retrievers import (
    ContextualCompressionRetriever,
    EnsembleRetriever,
)
from langchain_community.retrievers import BM25Retriever
from langchain_core.callbacks import AsyncCallbackManagerForRetrieverRun, CallbackManagerForRetrieverRun, Callbacks
from langchain_core.documents import BaseDocumentCompressor, Document
from langchain_core.retrievers import BaseRetriever

from local_llm.config import (
    RAG_EMBEDDING_CONTENT_PREFIX,
    RAG_EMBEDDING_PREFIX_FIELD_NAME,
    RAG_EMBEDDING_QUERY_PREFIX,
)
from local_llm.constants import ERROR_MESSAGES
from local_llm.env import (
    AIOHTTP_CLIENT_ALLOW_REDIRECTS,
    AIOHTTP_CLIENT_SESSION_SSL,
    AIOHTTP_CLIENT_TIMEOUT,
    BYPASS_RETRIEVAL_ACCESS_CONTROL,
    ENABLE_FORWARD_USER_INFO_HEADERS,
    ENABLE_RETRIEVAL_UNSCOPED_COLLECTIONS,
    OFFLINE_MODE,
    REQUESTS_TIMEOUT_PROCESSING,
)
from local_llm.models.access_grants import AccessGrants
from local_llm.models.chats import Chats
from local_llm.models.config import Config
from local_llm.models.files import Files
from local_llm.models.folders import Folders
from local_llm.models.knowledge import Knowledges
from local_llm.models.notes import Notes
from local_llm.models.users import UserModel
from local_llm.retrieval.external import retrieve_external_knowledge
from local_llm.retrieval.loaders.youtube import YoutubeLoader
from local_llm.retrieval.prefixes import resolve as resolve_prefix
from local_llm.retrieval.strict import strict
from local_llm.retrieval.vector.async_client import ASYNC_VECTOR_DB_CLIENT
from local_llm.retrieval.vector.factory import VECTOR_DB_CLIENT
from local_llm.retrieval.vector.main import GetResult, SearchResult
from local_llm.retrieval.web.utils import get_web_loader
from local_llm.utils.access_control.files import get_owner_accessible_folder_files, has_access_to_file
from local_llm.utils.access_control.folders import has_folder_access
from local_llm.utils.headers import get_json_bearer_headers, include_user_info_headers
from local_llm.utils.misc import (
    embedding_batch_size_error,
    embedding_concurrency_error,
    get_content_from_message,
    get_message_list,
    reranking_batch_size_error,
)

log = logging.getLogger(__name__)


def is_youtube_url(url: str) -> bool:
    youtube_regex = r'^(https?://)?(www\.)?(youtube\.com|youtu\.be)/.+$'
    return re.match(youtube_regex, url) is not None


LOADER_CONFIG_KEYS = {
    'file_max_size': 'rag.file.max_size',
    'youtube_language': 'rag.youtube_loader_language',
    'youtube_proxy_url': 'rag.youtube_loader_proxy_url',
    'web_loader_ssl_verification': 'web.loader.ssl_verification',
    'web_loader_concurrent_requests': 'web.loader.concurrent_requests',
    'web_search_trust_env': 'web.search.trust_env',
    'web_loader_engine': 'web.loader.engine',
    'web_loader_timeout': 'web.loader.timeout',
    'playwright_ws_url': 'web.loader.playwright_ws_url',
    'playwright_timeout': 'web.loader.playwright_timeout',
    'firecrawl_api_key': 'web.loader.firecrawl_api_key',
    'firecrawl_api_url': 'web.loader.firecrawl_api_url',
    'firecrawl_timeout': 'web.loader.firecrawl_timeout',
    'tavily_api_key': 'web.search.tavily_api_key',
    'tavily_extract_depth': 'web.search.tavily_extract_depth',
    'microsoft_web_iq_api_base_url': 'web.search.microsoft_web_iq_api_base_url',
    'microsoft_web_iq_api_key': 'web.search.microsoft_web_iq_api_key',
    'microsoft_web_iq_language': 'web.search.microsoft_web_iq_language',
    'external_web_loader_url': 'web.loader.external_web_loader_url',
    'external_web_loader_api_key': 'web.loader.external_web_loader_api_key',
    'CONTENT_EXTRACTION_ENGINE': 'rag.content_extraction_engine',
    'DATALAB_MARKER_API_KEY': 'rag.datalab_marker_api_key',
    'DATALAB_MARKER_API_BASE_URL': 'rag.datalab_marker_api_base_url',
    'DATALAB_MARKER_ADDITIONAL_CONFIG': 'rag.datalab_marker_additional_config',
    'DATALAB_MARKER_SKIP_CACHE': 'rag.datalab_marker_skip_cache',
    'DATALAB_MARKER_FORCE_OCR': 'rag.datalab_marker_force_ocr',
    'DATALAB_MARKER_PAGINATE': 'rag.datalab_marker_paginate',
    'DATALAB_MARKER_STRIP_EXISTING_OCR': 'rag.datalab_marker_strip_existing_ocr',
    'DATALAB_MARKER_DISABLE_IMAGE_EXTRACTION': 'rag.datalab_marker_disable_image_extraction',
    'DATALAB_MARKER_FORMAT_LINES': 'rag.datalab_marker_format_lines',
    'DATALAB_MARKER_USE_LLM': 'rag.datalab_marker_use_llm',
    'DATALAB_MARKER_OUTPUT_FORMAT': 'rag.datalab_marker_output_format',
    'EXTERNAL_DOCUMENT_LOADER_URL': 'rag.external_document_loader_url',
    'EXTERNAL_DOCUMENT_LOADER_API_KEY': 'rag.external_document_loader_api_key',
    'EXTERNAL_DOCUMENT_LOADER_HEADERS': 'rag.external_document_loader_headers',
    'TIKA_SERVER_URL': 'rag.tika_server_url',
    'TIKA_SERVER_VERSION': 'rag.tika_server_version',
    'DOCLING_SERVER_URL': 'rag.docling_server_url',
    'DOCLING_API_KEY': 'rag.docling_api_key',
    'DOCLING_PARAMS': 'rag.docling_params',
    'PDF_EXTRACT_IMAGES': 'rag.pdf_extract_images',
    'PDF_LOADER_MODE': 'rag.pdf_loader_mode',
    'DOCUMENT_INTELLIGENCE_ENDPOINT': 'rag.document_intelligence_endpoint',
    'DOCUMENT_INTELLIGENCE_KEY': 'rag.document_intelligence_key',
    'DOCUMENT_INTELLIGENCE_MODEL': 'rag.document_intelligence_model',
    'MISTRAL_OCR_API_BASE_URL': 'rag.mistral_ocr_api_base_url',
    'MISTRAL_OCR_API_KEY': 'rag.mistral_ocr_api_key',
    'MISTRAL_OCR_USE_BASE64': 'rag.mistral_ocr_use_base64',
    'PADDLEOCR_VL_BASE_URL': 'rag.paddleocr_vl_base_url',
    'PADDLEOCR_VL_TOKEN': 'rag.paddleocr_vl_token',
    'MINERU_API_MODE': 'rag.mineru_api_mode',
    'MINERU_API_URL': 'rag.mineru_api_url',
    'MINERU_API_KEY': 'rag.mineru_api_key',
    'MINERU_API_TIMEOUT': 'rag.mineru_api_timeout',
    'MINERU_PARAMS': 'rag.mineru_params',
    'MINERU_FILE_EXTENSIONS': 'rag.mineru_file_extensions',
}


async def get_loader_config():
    values = await Config.get_many(*LOADER_CONFIG_KEYS.values())
    return {name: values.get(key) for name, key in LOADER_CONFIG_KEYS.items()}


def get_loader(request, url: str, config: dict):
    if is_youtube_url(url):
        return YoutubeLoader(
            url,
            language=config.get('youtube_language'),
            proxy_url=config.get('youtube_proxy_url'),
        )
    return get_web_loader(
        url,
        verify_ssl=config.get('web_loader_ssl_verification'),
        requests_per_second=config.get('web_loader_concurrent_requests'),
        trust_env=config.get('web_search_trust_env'),
        loader_config=config,
    )


def build_loader_from_config(request, config: dict):
    """Build a Loader instance with the admin's configured extraction engine settings."""
    from local_llm.retrieval.loaders.main import Loader

    loader_config = {key: config.get(key) for key in LOADER_CONFIG_KEYS if key.isupper()}
    loader_config['FILE_MAX_SIZE'] = config.get('file_max_size')
    return Loader(
        engine=loader_config['CONTENT_EXTRACTION_ENGINE'],
        **{key: value for key, value in loader_config.items() if key != 'CONTENT_EXTRACTION_ENGINE'},
    )


def _extract_text_from_binary_response(
    request, response: requests.Response, url: str, loader_config: dict
) -> tuple[str, list]:
    """Download response body to a temp file and extract text using the Loader pipeline."""
    import mimetypes
    import tempfile
    import urllib.parse

    content_type = response.headers.get('Content-Type', '').split(';')[0].strip()

    # Derive filename from URL path, falling back to Content-Disposition or mime guess
    url_path = urllib.parse.urlparse(url).path
    filename = os.path.basename(url_path) if url_path else ''

    if not filename or '.' not in filename:
        # Try Content-Disposition header
        cd = response.headers.get('Content-Disposition', '')
        if 'filename=' in cd:
            filename = cd.split('filename=')[-1].strip('"\'')

    if not filename or '.' not in filename:
        ext = mimetypes.guess_extension(content_type) or ''
        filename = f'download{ext}'

    suffix = '.' + filename.split('.')[-1].lower() if '.' in filename else ''

    max_size = loader_config.get('file_max_size')
    max_bytes = int(max_size) * 1024 * 1024 if max_size else 0

    tmp_fd, tmp_path = tempfile.mkstemp(suffix=suffix)
    try:
        downloaded = 0
        # Stream to disk; response.content buffers the whole body in memory first.
        with os.fdopen(tmp_fd, 'wb') as tmp:
            for chunk in response.iter_content(64 * 1024):
                downloaded += len(chunk)
                if max_bytes and downloaded > max_bytes:
                    raise ValueError(ERROR_MESSAGES.FILE_TOO_LARGE(size=f'{max_size} MB'))
                tmp.write(chunk)

        loader = build_loader_from_config(request, loader_config)
        docs = loader.load(filename, content_type, tmp_path)
        for doc in docs:
            doc.metadata['source'] = url
        content = ' '.join([doc.page_content for doc in docs])
        return content, docs
    finally:
        os.remove(tmp_path)


TEXT_APPLICATION_CONTENT_TYPES = {
    'application/javascript',
    'application/json',
    'application/xml',
    'application/x-javascript',
}


def _is_text_content_type(content_type: str) -> bool:
    """Return True if the content type should be handled by the web loader."""
    ct = content_type.split(';')[0].strip().lower()
    if not ct:
        return True
    if ct.startswith('text/'):
        return True
    if ct in TEXT_APPLICATION_CONTENT_TYPES:
        return True
    return ct.endswith(('+xml', '+json'))


async def get_content_from_url(request, url: str) -> str:
    loader_config = await get_loader_config()

    # The rest of this function performs synchronous, blocking work: an SSRF-guarded
    # `requests` probe and a synchronous document loader (`loader.load()`). Run it in a
    # worker thread so the event loop stays free while waiting on network/parsing.
    return await asyncio.to_thread(_get_content_from_url_sync, request, url, loader_config)


def _get_content_from_url_sync(request, url: str, loader_config):
    from local_llm.retrieval.web.utils import get_ssrf_safe_requests_session, validate_url

    # Validate URL before making any request (blocks private IPs, non-HTTP, filter list)
    validate_url(url)

    # YouTube URLs (including youtu.be short links) should go straight to
    # YoutubeLoader, which uses youtube-transcript-api and never needs the
    # HTTP response body.  Probing the URL first is harmful for short URLs:
    # youtu.be returns a 303 redirect with Content-Type: application/binary
    # when allow_redirects=False, causing the binary-content path to run
    # and produce empty docs → HTTP 400.
    if is_youtube_url(url):
        loader = get_loader(request, url, loader_config)
        docs = loader.load()
        content = ' '.join([doc.page_content for doc in docs])
        return content, docs

    # Streamed GET to check Content-Type without downloading the body.
    # allow_redirects=False prevents redirect-based SSRF: validate_url() above is
    # called on the originally-submitted URL only; following 3xx redirects without
    # re-validation would let an attacker reach private IPs (RFC1918, loopback,
    # cloud-metadata 169.254.169.254) via a public host that redirects internally.
    try:
        # Probe through the connect-time SSRF guard; bare requests.get re-resolves (DNS-rebinding gap).
        session = get_ssrf_safe_requests_session()
        response = session.get(url, stream=True, timeout=30, allow_redirects=AIOHTTP_CLIENT_ALLOW_REDIRECTS)
        response.raise_for_status()
        content_type = response.headers.get('Content-Type', '')
    except Exception:
        content_type = ''
        response = None

    # Text / HTML / unknown — use the configured web loader
    if response is None or _is_text_content_type(content_type):
        if response is not None:
            response.close()
        loader = get_loader(request, url, loader_config)
        docs = loader.load()
        content = ' '.join([doc.page_content for doc in docs])
        return content, docs

    # Binary content (PDF, DOCX, XLSX, PPTX, etc.) — download and extract
    try:
        return _extract_text_from_binary_response(request, response, url, loader_config)
    finally:
        response.close()


CHUNK_HASH_KEY = '_chunk_hash'


def _content_hash(text: str) -> str:
    """SHA-256 hash of text, used as a stable chunk identifier for RRF dedup."""
    return hashlib.sha256(text.encode()).hexdigest()


class VectorSearchRetriever(BaseRetriever):
    collection_name: Any
    embedding_function: Any
    top_k: int

    def _get_relevant_documents(self, query: str, *, run_manager: CallbackManagerForRetrieverRun) -> list[Document]:
        """Get documents relevant to a query.

        Args:
            query: String to find relevant documents for.
            run_manager: The callback handler to use.

        Returns:
            List of relevant documents.
        """
        return []

    async def _aget_relevant_documents(
        self,
        query: str,
        *,
        run_manager: CallbackManagerForRetrieverRun,
    ) -> list[Document]:
        embedding = await self.embedding_function(query, RAG_EMBEDDING_QUERY_PREFIX)
        result = await ASYNC_VECTOR_DB_CLIENT.search(
            collection_name=self.collection_name,
            vectors=[embedding],
            limit=self.top_k,
        )

        return _search_result_to_documents(result)


class _StoredTextRetriever(BaseRetriever):
    """Another retriever's documents, each with its chunk's stored text as content.

    With enriched texts on, BM25 scores each chunk with its filename, title,
    headings and source appended. That text is for scoring only: kept as the
    content, it reached the reranker, the model and the citations (#357).
    Chunks are matched by the hash of their stored text, CHUNK_HASH_KEY.
    """

    retriever: Any
    texts_by_hash: dict[str, str]

    def _stored(self, documents: list[Document]) -> list[Document]:
        return [
            Document(
                page_content=self.texts_by_hash.get(
                    str(document.metadata.get(CHUNK_HASH_KEY, '')), document.page_content
                ),
                metadata=document.metadata,
            )
            for document in documents
        ]

    def _get_relevant_documents(self, query: str, *, run_manager: CallbackManagerForRetrieverRun) -> list[Document]:
        return self._stored(self.retriever.invoke(query))

    async def _aget_relevant_documents(
        self,
        query: str,
        *,
        run_manager: AsyncCallbackManagerForRetrieverRun,
    ) -> list[Document]:
        return self._stored(await self.retriever.ainvoke(query))


def query_doc(collection_name: str, query_embedding: list[float], k: int, user: UserModel = None):
    try:
        log.debug('query_doc:doc %s', collection_name)
        result = VECTOR_DB_CLIENT.search(
            collection_name=collection_name,
            vectors=[query_embedding],
            limit=k,
        )

        if result:
            log.info('query_doc:result %s %s', result.ids, result.metadatas)

        return result
    except Exception as e:
        log.exception(f'Error querying doc {collection_name} with limit {k}: {e}')
        raise e


def get_doc(collection_name: str, user: UserModel = None):
    try:
        log.debug('get_doc:doc %s', collection_name)
        result = VECTOR_DB_CLIENT.get(collection_name=collection_name)

        if result:
            log.info('query_doc:result %s %s', result.ids, result.metadatas)

        return result
    except Exception as e:
        log.exception(f'Error getting doc {collection_name}: {e}')
        raise e


def get_enriched_texts(collection_result: GetResult) -> list[str]:
    enriched_texts = []
    for idx, text in enumerate(collection_result.documents[0]):
        metadata = collection_result.metadatas[0][idx]
        metadata_parts = [text]

        # Add filename (repeat twice for extra weight in BM25 scoring)
        if metadata.get('name'):
            filename = metadata['name']
            filename_tokens = filename.replace('_', ' ').replace('-', ' ').replace('.', ' ')
            metadata_parts.append(f'Filename: {filename} {filename_tokens} {filename_tokens}')

        # Add title if available
        if metadata.get('title'):
            metadata_parts.append(f'Title: {metadata["title"]}')

        # Add document section headings if available (from markdown splitter)
        if metadata.get('headings') and isinstance(metadata['headings'], list):
            headings = ' > '.join(str(h) for h in metadata['headings'])
            metadata_parts.append(f'Section: {headings}')

        # Add source URL/path if available
        if metadata.get('source'):
            metadata_parts.append(f'Source: {metadata["source"]}')

        # Add snippet for web search results
        if metadata.get('snippet'):
            metadata_parts.append(f'Snippet: {metadata["snippet"]}')

        enriched_texts.append(' '.join(metadata_parts))

    return enriched_texts


def _search_result_to_documents(result: SearchResult | None) -> list[Document]:
    ids = result.ids[0] if result and result.ids else []
    metadatas = result.metadatas[0] if result and result.metadatas else []
    documents = result.documents[0] if result and result.documents else []
    distances = result.distances[0] if result and result.distances else []

    docs = []
    for idx in range(len(ids)):
        document = documents[idx]
        metadata = dict(metadatas[idx] or {})
        metadata[CHUNK_HASH_KEY] = _content_hash(document)
        if idx < len(distances):
            metadata.setdefault('score', distances[idx])
        docs.append(Document(metadata=metadata, page_content=document))
    return docs


def _supports_native_hybrid_search() -> bool:
    supports_hybrid_search = getattr(ASYNC_VECTOR_DB_CLIENT, 'supports_hybrid_search', None)
    if supports_hybrid_search is not None:
        return bool(supports_hybrid_search)
    return callable(getattr(ASYNC_VECTOR_DB_CLIENT, 'hybrid_search', None))


async def query_doc_with_native_hybrid_search(
    collection_name: str,
    query: str,
    embedding_function,
    k: int,
    reranking_function,
    k_reranker: int,
    r: float,
    hybrid_bm25_weight: float,
) -> dict | None:
    try:
        if not _supports_native_hybrid_search():
            return None

        query_vectors = []
        if hybrid_bm25_weight < 1:
            query_vectors = [await embedding_function(query, RAG_EMBEDDING_QUERY_PREFIX)]

        result = await ASYNC_VECTOR_DB_CLIENT.hybrid_search(
            collection_name=collection_name,
            query=query,
            vectors=query_vectors,
            limit=k,
            hybrid_bm25_weight=hybrid_bm25_weight,
        )
        if result is None:
            return None

        documents = _search_result_to_documents(result)
        if not documents and hybrid_bm25_weight >= 1:
            # Keywords only, and no chunk had any of them (or the query was only
            # stop words): vector search answers, rather than chat getting no
            # context at all (#347).
            vector_result = await ASYNC_VECTOR_DB_CLIENT.hybrid_search(
                collection_name=collection_name,
                query=query,
                vectors=[await embedding_function(query, RAG_EMBEDDING_QUERY_PREFIX)],
                limit=k,
                hybrid_bm25_weight=0.0,
            )
            documents = _search_result_to_documents(vector_result) if vector_result else []
        if not documents:
            return {'distances': [[]], 'documents': [[]], 'metadatas': [[]]}

        compressor = RerankCompressor(
            embedding_function=embedding_function,
            top_n=k_reranker,
            reranking_function=reranking_function,
            r_score=r,
        )
        compressed = await compressor.acompress_documents(documents, query)

        distances = [d.metadata.get('score') for d in compressed]
        documents = [d.page_content for d in compressed]
        metadatas = [d.metadata for d in compressed]

        if k < k_reranker:
            sorted_items = sorted(zip(distances, documents, metadatas, strict=True), key=lambda x: x[0], reverse=True)
            sorted_items = sorted_items[:k]

            if sorted_items:
                distances, documents, metadatas = map(list, zip(*sorted_items, strict=True))
            else:
                distances, documents, metadatas = [], [], []

        result = {
            'distances': [distances],
            'documents': [documents],
            'metadatas': [metadatas],
        }
        if compressor.fallback:
            result['fallback'] = compressor.fallback
        return result
    except Exception as e:
        if strict():
            raise
        log.debug('Native hybrid search failed for %s, falling back to legacy hybrid search: %s', collection_name, e)
        return None


async def query_doc_with_hybrid_search(
    collection_name: str,
    collection_result: GetResult | None,
    query: str,
    embedding_function,
    k: int,
    reranking_function,
    k_reranker: int,
    r: float,
    hybrid_bm25_weight: float,
    enable_enriched_texts: bool = False,
    native_hybrid_search: bool = True,
) -> dict:
    try:
        if native_hybrid_search and not enable_enriched_texts:
            native_result = await query_doc_with_native_hybrid_search(
                collection_name=collection_name,
                query=query,
                embedding_function=embedding_function,
                k=k,
                reranking_function=reranking_function,
                k_reranker=k_reranker,
                r=r,
                hybrid_bm25_weight=hybrid_bm25_weight,
            )
            if native_result is not None:
                return native_result

        if collection_result is None:
            collection_result = await ASYNC_VECTOR_DB_CLIENT.get(collection_name=collection_name)

        # First check if collection_result has the required attributes
        if (
            not collection_result
            or not hasattr(collection_result, 'documents')
            or not hasattr(collection_result, 'metadatas')
        ):
            if strict():
                raise ValueError(f'collection {collection_name} holds no documents')
            log.warning(f'query_doc_with_hybrid_search:no_docs {collection_name}')
            return {'documents': [], 'metadatas': [], 'distances': []}

        # Now safely check the documents content after confirming attributes exist
        if (
            not collection_result.documents
            or len(collection_result.documents) == 0
            or not collection_result.documents[0]
        ):
            if strict():
                raise ValueError(f'collection {collection_name} holds no documents')
            log.warning(f'query_doc_with_hybrid_search:no_docs {collection_name}')
            return {'documents': [], 'metadatas': [], 'distances': []}

        log.debug('query_doc_with_hybrid_search:doc %s', collection_name)

        original_texts = collection_result.documents[0]
        bm25_metadatas = [
            {**meta, CHUNK_HASH_KEY: _content_hash(original_texts[idx])}
            for idx, meta in enumerate(collection_result.metadatas[0])
        ]

        bm25_texts = get_enriched_texts(collection_result) if enable_enriched_texts else original_texts

        bm25_retriever = BM25Retriever.from_texts(
            texts=bm25_texts,
            metadatas=bm25_metadatas,
        )
        bm25_retriever.k = k
        if enable_enriched_texts:
            bm25_retriever = _StoredTextRetriever(
                retriever=bm25_retriever,
                texts_by_hash={meta[CHUNK_HASH_KEY]: original_texts[idx] for idx, meta in enumerate(bm25_metadatas)},
            )

        vector_search_retriever = VectorSearchRetriever(
            collection_name=collection_name,
            embedding_function=embedding_function,
            top_k=k,
        )

        # Use CHUNK_HASH_KEY for dedup so enriched BM25 texts don't defeat RRF
        if hybrid_bm25_weight <= 0:
            ensemble_retriever = EnsembleRetriever(
                retrievers=[vector_search_retriever],
                weights=[1.0],
                id_key=CHUNK_HASH_KEY,
            )
        elif hybrid_bm25_weight >= 1:
            ensemble_retriever = EnsembleRetriever(
                retrievers=[bm25_retriever],
                weights=[1.0],
                id_key=CHUNK_HASH_KEY,
            )
        else:
            ensemble_retriever = EnsembleRetriever(
                retrievers=[bm25_retriever, vector_search_retriever],
                weights=[hybrid_bm25_weight, 1.0 - hybrid_bm25_weight],
                id_key=CHUNK_HASH_KEY,
            )

        compressor = RerankCompressor(
            embedding_function=embedding_function,
            top_n=k_reranker,
            reranking_function=reranking_function,
            r_score=r,
        )

        compression_retriever = ContextualCompressionRetriever(
            base_compressor=compressor, base_retriever=ensemble_retriever
        )

        result = await compression_retriever.ainvoke(query)

        distances = [d.metadata.get('score') for d in result]
        documents = [d.page_content for d in result]
        metadatas = [d.metadata for d in result]

        # retrieve only min(k, k_reranker) items, sort and cut by distance if k < k_reranker
        if k < k_reranker:
            sorted_items = sorted(zip(distances, documents, metadatas, strict=True), key=lambda x: x[0], reverse=True)
            sorted_items = sorted_items[:k]

            if sorted_items:
                distances, documents, metadatas = map(list, zip(*sorted_items, strict=True))
            else:
                distances, documents, metadatas = [], [], []

        result = {
            'distances': [distances],
            'documents': [documents],
            'metadatas': [metadatas],
        }
        if compressor.fallback:
            result['fallback'] = compressor.fallback

        log.info('query_doc_with_hybrid_search:result %s %s', result['metadatas'], result['distances'])
        return result
    except Exception as e:
        log.exception(f'Error querying doc {collection_name} with hybrid search: {e}')
        raise e


def merge_get_results(get_results: list[dict]) -> dict:
    # Initialize lists to store combined data
    combined_documents = []
    combined_metadatas = []
    combined_ids = []

    for data in get_results:
        combined_documents.extend(data['documents'][0])
        combined_metadatas.extend(data['metadatas'][0])
        combined_ids.extend(data['ids'][0])

    # Create the output dictionary
    result = {
        'documents': [combined_documents],
        'metadatas': [combined_metadatas],
        'ids': [combined_ids],
    }

    return result


def merge_and_sort_query_results(query_results: list[dict], k: int) -> dict:
    # Initialize lists to store combined data
    combined = dict()  # To store documents with unique document hashes

    for data in query_results:
        if (
            len(data.get('distances', [])) == 0
            or len(data.get('documents', [])) == 0
            or len(data.get('metadatas', [])) == 0
        ):
            continue

        distances = data['distances'][0]
        documents = data['documents'][0]
        metadatas = data['metadatas'][0]

        for distance, document, metadata in zip(distances, documents, metadatas, strict=True):
            if isinstance(document, str):
                doc_hash = (metadata or {}).get(CHUNK_HASH_KEY) or _content_hash(document)

                if doc_hash not in combined:
                    combined[doc_hash] = (distance, document, metadata)
                    continue  # if doc is new, no further comparison is needed

                # if doc is alredy in, but new distance is better, update
                if distance > combined[doc_hash][0]:
                    combined[doc_hash] = (distance, document, metadata)

    combined = list(combined.values())
    # Sort the list based on distances
    combined.sort(key=lambda x: x[0], reverse=True)

    # Slice to keep only the top k elements
    sorted_distances, sorted_documents, sorted_metadatas = zip(*combined[:k], strict=True) if combined else ([], [], [])

    # Create and return the output dictionary
    merged = {
        'distances': [list(sorted_distances)],
        'documents': [list(sorted_documents)],
        'metadatas': [list(sorted_metadatas)],
    }
    # A search that fell back scored on another scale; the merge says so (#503).
    fallback = next((data['fallback'] for data in query_results if data.get('fallback')), None)
    if fallback:
        merged['fallback'] = fallback
    return merged


CHUNK_INDEX_KEY = 'chunk_index'


def number_chunks(metadatas: list[dict]) -> None:
    """Gives each chunk its place in its file, CHUNK_INDEX_KEY, counted in list order (#355).

    Chunks are numbered within their file (`file_id`, else `source`), since one
    save can hold several. The splitters' `start_index` is no order: it starts
    again at 0 for every markdown section and every PDF page.
    """
    counts: dict[str, int] = {}
    for metadata in metadatas:
        group = str(metadata.get('file_id') or metadata.get('source') or '')
        metadata[CHUNK_INDEX_KEY] = counts.get(group, 0)
        counts[group] = metadata[CHUNK_INDEX_KEY] + 1


def in_document_order(result: dict) -> dict:
    """A collection's chunks, each file's in the order they were saved in (#355).

    Vector stores return a collection in no set order: pgvector has no ORDER
    BY, and its ids are random, so after deletes and a VACUUM a file's chunks
    could come back shuffled and a full-context read garbled the document.
    Files keep the order they first appear in; a file's chunks are sorted by
    CHUNK_INDEX_KEY. Chunks saved before it existed have none and keep their
    stored order, after any that have one.
    """
    if not (result.get('documents') and result.get('metadatas') and result.get('ids')):
        return result
    documents, metadatas, ids = result['documents'][0], result['metadatas'][0], result['ids'][0]
    first_seen: dict[str, int] = {}

    def key(position: int):
        metadata = metadatas[position] or {}
        file_key = str(metadata.get('file_id') or metadata.get('source') or '')
        group = first_seen.setdefault(file_key, len(first_seen))
        index = metadata.get(CHUNK_INDEX_KEY)
        if isinstance(index, int) and not isinstance(index, bool):
            return (group, 0, index, position)
        return (group, 1, 0, position)

    # Keys in input order, so a file's group is where it first appears.
    keys = [key(position) for position in range(len(documents))]
    order = sorted(range(len(documents)), key=keys.__getitem__)
    return {
        **result,
        'documents': [[documents[i] for i in order]],
        'metadatas': [[metadatas[i] for i in order]],
        'ids': [[ids[i] for i in order]],
    }


def get_all_items_from_collections(collection_names: list[str]) -> dict:
    results = []

    for collection_name in collection_names:
        if collection_name:
            try:
                result = get_doc(collection_name=collection_name)
                if result is not None:
                    results.append(in_document_order(result.model_dump()))
            except Exception as e:
                log.exception(f'Error when querying the collection: {e}')
        else:
            pass

    return merge_get_results(results)


async def query_collection(
    request,
    collection_names: list[str],
    queries: list[str],
    embedding_function,
    k: int,
    allow_hybrid: bool = True,
) -> dict:
    """Vector search over the collections, or hybrid search when it is enabled.

    allow_hybrid=False keeps it to vector search whatever the setting: a caller
    that asked for no hybrid search used to get it anyway (#354).
    """
    config = await Config.get_many(
        'rag.enable_hybrid_search',
        'rag.top_k_reranker',
        'rag.relevance_threshold',
        'rag.hybrid_bm25_weight',
        'rag.enable_hybrid_search_enriched_texts',
    )
    # When request is provided, try hybrid search + reranking if enabled
    hybrid_failed = False
    if request and allow_hybrid and config.get('rag.enable_hybrid_search'):
        try:
            reranking_function = (
                (lambda query, documents: request.app.state.RERANKING_FUNCTION(query, documents))
                if request.app.state.RERANKING_FUNCTION
                else None
            )
            return await query_collection_with_hybrid_search(
                collection_names=collection_names,
                queries=queries,
                embedding_function=embedding_function,
                k=k,
                reranking_function=reranking_function,
                k_reranker=config.get('rag.top_k_reranker'),
                r=config.get('rag.relevance_threshold'),
                hybrid_bm25_weight=config.get('rag.hybrid_bm25_weight'),
                enable_enriched_texts=config.get('rag.enable_hybrid_search_enriched_texts'),
            )
        except Exception as e:
            log.debug('Hybrid search failed, falling back to vector search: %s', e)
            hybrid_failed = True

    results = []
    error = False

    def process_query_collection(collection_name, query_embedding):
        try:
            if collection_name:
                result = query_doc(
                    collection_name=collection_name,
                    k=k,
                    query_embedding=query_embedding,
                )
                if result is not None:
                    return result.model_dump(), None
            return None, None
        except Exception as e:
            if strict():
                raise
            log.exception(f'Error when querying the collection: {e}')
            return None, e

    # Sanitize: filter out None/empty queries to prevent embedding crashes
    # (e.g. when get_last_user_message returns None)
    queries = [q for q in queries if q]
    if not queries:
        log.warning('query_collection: all queries were None or empty, returning empty results')
        return {'distances': [[]], 'documents': [[]], 'metadatas': [[]]}

    # Generate all query embeddings (in one call)
    query_embeddings = await embedding_function(queries, prefix=RAG_EMBEDDING_QUERY_PREFIX)
    log.debug('query_collection: processing %s queries across %s collections', len(queries), len(collection_names))

    task_results = await asyncio.gather(
        *[
            asyncio.to_thread(process_query_collection, collection_name, query_embedding)
            for query_embedding in query_embeddings
            for collection_name in collection_names
        ]
    )

    for result, err in task_results:
        if err is not None:
            error = True
        elif result is not None:
            results.append(result)

    if error and not results:
        log.warning('All collection queries failed. No results returned.')

    merged = merge_and_sort_query_results(results, k=k)
    if hybrid_failed:
        # Vector scores, not the hybrid search's: another scale (#503).
        merged['fallback'] = 'vector'
    return merged


async def query_collection_with_hybrid_search(
    collection_names: list[str],
    queries: list[str],
    embedding_function,
    k: int,
    reranking_function,
    k_reranker: int,
    r: float,
    hybrid_bm25_weight: float,
    enable_enriched_texts: bool = False,
) -> dict:
    results = []
    error = False

    if not enable_enriched_texts:

        async def process_native_query(collection_name, query):
            result = await query_doc_with_native_hybrid_search(
                collection_name=collection_name,
                query=query,
                embedding_function=embedding_function,
                k=k,
                reranking_function=reranking_function,
                k_reranker=k_reranker,
                r=r,
                hybrid_bm25_weight=hybrid_bm25_weight,
            )
            return result

        native_task_results = await asyncio.gather(
            *[process_native_query(collection_name, query) for collection_name in collection_names for query in queries]
        )
        if native_task_results and all(result is not None for result in native_task_results):
            return merge_and_sort_query_results(native_task_results, k=k)

    # Fetch every collection's contents once up front so the
    # per-query/per-document loop below can reuse them. Each fetch
    # offloads to a worker thread, so run them concurrently with
    # `asyncio.gather` instead of awaiting them serially — otherwise
    # latency scales linearly with `len(collection_names)`.
    log.debug(
        'query_collection_with_hybrid_search: prefetching %d collections',
        len(collection_names),
    )

    async def _fetch_collection(name: str):
        try:
            return name, await ASYNC_VECTOR_DB_CLIENT.get(collection_name=name)
        except Exception as e:
            if strict():
                raise
            log.exception(f'Failed to fetch collection {name}: {e}')
            return name, None

    collection_results = dict(await asyncio.gather(*(_fetch_collection(name) for name in collection_names)))

    log.info('Starting hybrid search for %s queries in %s collections...', len(queries), len(collection_names))

    async def process_query(collection_name, query):
        try:
            result = await query_doc_with_hybrid_search(
                collection_name=collection_name,
                collection_result=collection_results[collection_name],
                query=query,
                embedding_function=embedding_function,
                k=k,
                reranking_function=reranking_function,
                k_reranker=k_reranker,
                r=r,
                hybrid_bm25_weight=hybrid_bm25_weight,
                enable_enriched_texts=enable_enriched_texts,
                native_hybrid_search=False,
            )
            return result, None
        except Exception as e:
            if strict():
                raise
            log.exception(f'Error when querying the collection with hybrid_search: {e}')
            return None, e

    # Prepare tasks for all collections and queries
    # Avoid running any tasks for collections that failed to fetch data (have assigned None)
    tasks = [
        (collection_name, query)
        for collection_name in collection_names
        if collection_results[collection_name] is not None
        for query in queries
    ]

    # Run all queries in parallel using asyncio.gather
    task_results = await asyncio.gather(*[process_query(collection_name, query) for collection_name, query in tasks])

    for result, err in task_results:
        if err is not None:
            error = True
        elif result is not None:
            results.append(result)

    if error and not results:
        raise Exception('Hybrid search failed for all collections. Using Non-hybrid search as fallback.')

    return merge_and_sort_query_results(results, k=k)


def generate_openai_batch_embeddings(
    model: str,
    texts: list[str],
    url: str = 'https://api.openai.com/v1',
    key: str = '',
    prefix: str = None,
    user: UserModel = None,
) -> list[list[float]]:
    log.debug('generate_openai_batch_embeddings:model %s batch size: %s', model, len(texts))
    json_data = {'input': texts, 'model': model}
    if isinstance(RAG_EMBEDDING_PREFIX_FIELD_NAME, str) and isinstance(prefix, str):
        json_data[RAG_EMBEDDING_PREFIX_FIELD_NAME] = prefix

    headers = get_json_bearer_headers(key)
    if ENABLE_FORWARD_USER_INFO_HEADERS and user:
        headers = include_user_info_headers(headers, user)

    r = requests.post(
        f'{url}/embeddings',
        headers=headers,
        json=json_data,
        timeout=REQUESTS_TIMEOUT_PROCESSING,
    )
    r.raise_for_status()
    data = r.json()
    if 'data' in data:
        return [elem['embedding'] for elem in data['data']]
    else:
        raise ValueError("Unexpected OpenAI embeddings response: missing 'data' key")


async def agenerate_openai_batch_embeddings(
    model: str,
    texts: list[str],
    url: str = 'https://api.openai.com/v1',
    key: str = '',
    prefix: str = None,
    user: UserModel = None,
) -> list[list[float]]:
    log.debug('agenerate_openai_batch_embeddings:model %s batch size: %s', model, len(texts))
    form_data = {'input': texts, 'model': model}
    if isinstance(RAG_EMBEDDING_PREFIX_FIELD_NAME, str) and isinstance(prefix, str):
        form_data[RAG_EMBEDDING_PREFIX_FIELD_NAME] = prefix

    headers = get_json_bearer_headers(key)
    if ENABLE_FORWARD_USER_INFO_HEADERS and user:
        headers = include_user_info_headers(headers, user)

    async with aiohttp.ClientSession(
        trust_env=True, timeout=aiohttp.ClientTimeout(total=AIOHTTP_CLIENT_TIMEOUT)
    ) as session:
        async with session.post(
            f'{url}/embeddings',
            headers=headers,
            json=form_data,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
        ) as r:
            r.raise_for_status()
            data = await r.json()
            if 'data' in data:
                return [item['embedding'] for item in data['data']]
            else:
                raise ValueError("Unexpected OpenAI embeddings response: missing 'data' key")


def generate_azure_openai_batch_embeddings(
    model: str,
    texts: list[str],
    url: str,
    key: str = '',
    version: str = '',
    prefix: str = None,
    user: UserModel = None,
) -> list[list[float]]:
    log.debug('generate_azure_openai_batch_embeddings:deployment %s batch size: %s', model, len(texts))
    json_data = {'input': texts}
    if isinstance(RAG_EMBEDDING_PREFIX_FIELD_NAME, str) and isinstance(prefix, str):
        json_data[RAG_EMBEDDING_PREFIX_FIELD_NAME] = prefix

    url = f'{url}/openai/deployments/{model}/embeddings?api-version={version}'

    for _ in range(5):
        headers = {
            'Content-Type': 'application/json',
            'api-key': key,
        }
        if ENABLE_FORWARD_USER_INFO_HEADERS and user:
            headers = include_user_info_headers(headers, user)

        r = requests.post(
            url,
            headers=headers,
            json=json_data,
            timeout=REQUESTS_TIMEOUT_PROCESSING,
        )
        if r.status_code == 429:
            retry = float(r.headers.get('Retry-After', '1'))
            time.sleep(retry)
            continue
        r.raise_for_status()
        data = r.json()
        if 'data' in data:
            return [elem['embedding'] for elem in data['data']]
        else:
            raise ValueError("Unexpected Azure OpenAI embeddings response: missing 'data' key")
    raise Exception('Azure OpenAI embedding request failed: max retries (429) exceeded')


async def agenerate_azure_openai_batch_embeddings(
    model: str,
    texts: list[str],
    url: str,
    key: str = '',
    version: str = '',
    prefix: str = None,
    user: UserModel = None,
) -> list[list[float]]:
    log.debug('agenerate_azure_openai_batch_embeddings:deployment %s batch size: %s', model, len(texts))
    form_data = {'input': texts}
    if isinstance(RAG_EMBEDDING_PREFIX_FIELD_NAME, str) and isinstance(prefix, str):
        form_data[RAG_EMBEDDING_PREFIX_FIELD_NAME] = prefix

    full_url = f'{url}/openai/deployments/{model}/embeddings?api-version={version}'

    headers = {
        'Content-Type': 'application/json',
        'api-key': key,
    }
    if ENABLE_FORWARD_USER_INFO_HEADERS and user:
        headers = include_user_info_headers(headers, user)

    async with aiohttp.ClientSession(
        trust_env=True, timeout=aiohttp.ClientTimeout(total=AIOHTTP_CLIENT_TIMEOUT)
    ) as session:
        async with session.post(
            full_url,
            headers=headers,
            json=form_data,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
        ) as r:
            r.raise_for_status()
            data = await r.json()
            if 'data' in data:
                return [item['embedding'] for item in data['data']]
            else:
                raise ValueError("Unexpected Azure OpenAI embeddings response: missing 'data' key")


def generate_ollama_batch_embeddings(
    model: str,
    texts: list[str],
    url: str,
    key: str = '',
    prefix: str = None,
    user: UserModel = None,
) -> list[list[float]]:
    log.debug('generate_ollama_batch_embeddings:model %s batch size: %s', model, len(texts))
    json_data = {'input': texts, 'model': model, 'truncate': True}
    if isinstance(RAG_EMBEDDING_PREFIX_FIELD_NAME, str) and isinstance(prefix, str):
        json_data[RAG_EMBEDDING_PREFIX_FIELD_NAME] = prefix

    headers = get_json_bearer_headers(key)
    if ENABLE_FORWARD_USER_INFO_HEADERS and user:
        headers = include_user_info_headers(headers, user)

    r = requests.post(
        f'{url}/api/embed',
        headers=headers,
        json=json_data,
        timeout=REQUESTS_TIMEOUT_PROCESSING,
    )
    if r.status_code != 200:
        error_detail = r.json().get('error', r.text)
        raise Exception(f'Ollama embed error ({r.status_code}): {error_detail}')
    data = r.json()

    if 'embeddings' in data:
        return data['embeddings']
    else:
        raise ValueError("Unexpected Ollama embeddings response: missing 'embeddings' key")


async def agenerate_ollama_batch_embeddings(
    model: str,
    texts: list[str],
    url: str,
    key: str = '',
    prefix: str = None,
    user: UserModel = None,
) -> list[list[float]]:
    log.debug('agenerate_ollama_batch_embeddings:model %s batch size: %s', model, len(texts))
    form_data = {'input': texts, 'model': model, 'truncate': True}
    if isinstance(RAG_EMBEDDING_PREFIX_FIELD_NAME, str) and isinstance(prefix, str):
        form_data[RAG_EMBEDDING_PREFIX_FIELD_NAME] = prefix

    headers = get_json_bearer_headers(key)
    if ENABLE_FORWARD_USER_INFO_HEADERS and user:
        headers = include_user_info_headers(headers, user)

    async with aiohttp.ClientSession(
        trust_env=True, timeout=aiohttp.ClientTimeout(total=AIOHTTP_CLIENT_TIMEOUT)
    ) as session:
        async with session.post(
            f'{url}/api/embed',
            headers=headers,
            json=form_data,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
        ) as r:
            if r.status != 200:
                error_data = await r.json()
                error_detail = error_data.get('error', str(error_data))
                raise Exception(f'Ollama embed error ({r.status}): {error_detail}')
            data = await r.json()
            if 'embeddings' in data:
                return data['embeddings']
            else:
                raise ValueError("Unexpected Ollama embeddings response: missing 'embeddings' key")


def get_embedding_function(
    embedding_engine,
    embedding_model,
    embedding_function,
    url,
    key,
    embedding_batch_size,
    azure_api_version=None,
    enable_async=True,
    concurrent_requests=0,
) -> Awaitable:
    # An environment variable or a value stored before Documents checked them
    # can still be unusable, and would fail every embedding: use the default (#638).
    if error := embedding_batch_size_error(embedding_batch_size):
        log.warning('%s Using 1 instead.', error)
        embedding_batch_size = 1
    if error := embedding_concurrency_error(concurrent_requests):
        log.warning('%s Using no limit instead.', error)
        concurrent_requests = 0
    if embedding_engine == '':
        # Sentence transformers: CPU-bound sync operation
        async def async_embedding_function(query, prefix=None, user=None):
            # Deferred so a missing local model degrades RAG instead of crashing boot.
            if embedding_function is None:
                raise ValueError(
                    'No embedding model is loaded. Set RAG_EMBEDDING_MODEL to a valid '
                    'SentenceTransformer model name, or configure an external '
                    'RAG_EMBEDDING_ENGINE (ollama, openai, azure_openai).'
                )
            prefix = resolve_prefix(prefix, embedding_model)
            return await asyncio.to_thread(
                (
                    lambda query, prefix=None: embedding_function.encode(
                        query,
                        batch_size=int(embedding_batch_size),
                        **({'prompt': prefix} if prefix else {}),
                    ).tolist()
                ),
                query,
                prefix,
            )

        return async_embedding_function
    elif embedding_engine in ['ollama', 'openai', 'azure_openai']:

        def embedding_function(query, prefix=None, user=None):
            return generate_embeddings(
                engine=embedding_engine,
                model=embedding_model,
                text=query,
                prefix=prefix,
                url=url,
                key=key,
                user=user,
                azure_api_version=azure_api_version,
            )

        async def async_embedding_function(query, prefix=None, user=None):
            prefix = resolve_prefix(prefix, embedding_model)
            if isinstance(query, list):
                # Create batches
                batches = [query[i : i + embedding_batch_size] for i in range(0, len(query), embedding_batch_size)]

                if enable_async:
                    log.debug('generate_multiple_async: Processing %s batches in parallel', len(batches))
                    # Use semaphore to limit concurrent embedding API requests
                    # 0 = unlimited (no semaphore)
                    if concurrent_requests:
                        semaphore = asyncio.Semaphore(concurrent_requests)

                        async def generate_batch_with_semaphore(batch):
                            async with semaphore:
                                return await embedding_function(batch, prefix=prefix, user=user)

                        tasks = [generate_batch_with_semaphore(batch) for batch in batches]
                    else:
                        tasks = [embedding_function(batch, prefix=prefix, user=user) for batch in batches]
                    batch_results = await asyncio.gather(*tasks)
                else:
                    log.debug('generate_multiple_async: Processing %s batches sequentially', len(batches))
                    batch_results = []
                    for batch in batches:
                        batch_results.append(await embedding_function(batch, prefix=prefix, user=user))

                # Flatten results — raise if any batch failed
                embeddings = []
                for i, batch_embeddings in enumerate(batch_results):
                    if batch_embeddings is None:
                        raise Exception(f'Embedding generation failed for batch {i + 1}/{len(batches)}')
                    embeddings.extend(batch_embeddings)

                log.debug(
                    'generate_multiple_async: Generated %s embeddings from %s parallel batches',
                    len(embeddings),
                    len(batches),
                )
                return embeddings
            else:
                return await embedding_function(query, prefix, user)

        return async_embedding_function
    else:
        raise ValueError(f'Unknown embedding engine: {embedding_engine}')


async def generate_embeddings(
    engine: str,
    model: str,
    text: str | list[str],
    prefix: str | None = None,
    **kwargs,
):
    url = kwargs.get('url', '')
    key = kwargs.get('key', '')
    user = kwargs.get('user')

    if prefix is not None and RAG_EMBEDDING_PREFIX_FIELD_NAME is None:
        if isinstance(text, list):
            text = [f'{prefix}{text_element}' for text_element in text]
        else:
            text = f'{prefix}{text}'

    if engine == 'ollama':
        embeddings = await agenerate_ollama_batch_embeddings(
            **{
                'model': model,
                'texts': text if isinstance(text, list) else [text],
                'url': url,
                'key': key,
                'prefix': prefix,
                'user': user,
            }
        )
        if embeddings is None:
            return None
        return embeddings[0] if isinstance(text, str) else embeddings
    elif engine == 'openai':
        embeddings = await agenerate_openai_batch_embeddings(
            model, text if isinstance(text, list) else [text], url, key, prefix, user
        )
        if embeddings is None:
            return None
        return embeddings[0] if isinstance(text, str) else embeddings
    elif engine == 'azure_openai':
        azure_api_version = kwargs.get('azure_api_version', '')
        embeddings = await agenerate_azure_openai_batch_embeddings(
            model,
            text if isinstance(text, list) else [text],
            url,
            key,
            azure_api_version,
            prefix,
            user,
        )
        if embeddings is None:
            return None
        return embeddings[0] if isinstance(text, str) else embeddings


def get_reranking_function(reranking_engine, reranking_model, reranking_function, reranking_batch_size=32):
    if reranking_function is None:
        return None
    # As for embedding: an unusable size from the environment or storage would
    # turn every hybrid search into a vector search (#638).
    if error := reranking_batch_size_error(reranking_batch_size):
        log.warning('%s Using 32 instead.', error)
        reranking_batch_size = 32
    if reranking_engine == 'external':
        return lambda query, documents, user=None: reranking_function.predict(
            [(query, doc.page_content) for doc in documents], user=user
        )
    else:
        return lambda query, documents, user=None: reranking_function.predict(
            [(query, doc.page_content) for doc in documents], batch_size=int(reranking_batch_size)
        )


#: Collections a retrieval benchmark makes and drops (benchmarks/retrieval/runner.py).
BENCHMARK_COLLECTION_PREFIX = 'benchmark-retrieval-'

# UUIDs, SHA-256 digests, and prefixed variants thereof all fit [A-Za-z0-9_-].
# Anything else cannot be a real Local LLM collection and is refused.
_SAFE_COLLECTION_NAME_RE = re.compile(r'^[A-Za-z0-9_-]{1,255}$')


def _is_safe_collection_name(name: str) -> bool:
    return isinstance(name, str) and bool(_SAFE_COLLECTION_NAME_RE.match(name))


async def filter_accessible_collections(
    collection_names: set[str],
    user: UserModel,
    access_type: str = 'read',
) -> set[str]:
    """
    Return only the collection names the user is allowed to access.
    Admins bypass all checks.  For non-admins the policy is:

      - any name with characters outside [A-Za-z0-9_-] → rejected
      - file-*          → validated via has_access_to_file
      - user-memory-*   → must match user's own memory collection
      - web-search-*    → ephemeral per-query collections, owner-bound to web-search-{user.id}-*
      - knowledge-bases → always denied (system meta-collection)
      - everything else → if the name matches a knowledge base, validated
                          via Knowledges.check_access_by_user_id; if no
                          such KB exists, denied by default.  When
                          ENABLE_RETRIEVAL_UNSCOPED_COLLECTIONS is True,
                          the name is treated as a legacy/ephemeral
                          collection and allowed.
    """
    # Applied before the admin bypass — malformed names should never reach the vector store.
    safe_names = {n for n in collection_names if _is_safe_collection_name(n)}
    rejected = collection_names - safe_names
    if rejected:
        log.warning(
            'filter_accessible_collections: rejected %d collection name(s) with unsafe characters (user_id=%s)',
            len(rejected),
            getattr(user, 'id', '<unknown>'),
        )

    if user.role == 'admin':
        return safe_names

    validated = set()
    for name in safe_names:
        if name == 'knowledge-bases' or name.startswith(BENCHMARK_COLLECTION_PREFIX):
            # System meta-collection, or a benchmark's own — never exposed to non-admins.
            continue
        elif name.startswith('file-'):
            file_id = name[len('file-') :]
            if await has_access_to_file(file_id=file_id, access_type=access_type, user=user):
                validated.add(name)
        elif name.startswith('user-memory-'):
            if name == f'user-memory-{user.id}':
                validated.add(name)
        elif name.startswith('web-search-'):
            # Ephemeral per-query collections, owner-bound: process_web_search mints
            # them as web-search-{user.id}-<hash>, so only the creator may read/write.
            if name.startswith(f'web-search-{user.id}-'):
                validated.add(name)
        else:
            # May be a knowledge-base ID or a legacy/ephemeral collection.
            # If it IS a KB, enforce access control.  If no such KB
            # exists, the behaviour depends on
            # ENABLE_RETRIEVAL_UNSCOPED_COLLECTIONS:
            #   False (default) — deny (closes the unscoped namespace)
            #   True  — allow (preserves legacy behaviour)
            if await Knowledges.check_access_by_user_id(name, user.id, permission=access_type):
                validated.add(name)
            elif ENABLE_RETRIEVAL_UNSCOPED_COLLECTIONS and not await Knowledges.get_knowledge_by_id(name):
                # Not a KB at all — legacy/ephemeral collection, allow
                validated.add(name)
    return validated


@dataclass
class _SourceContext:
    """What every item's source lookup needs, and the collections already searched across items."""

    request: Any
    user: UserModel | None
    queries: list
    k: Any
    bypass_embedding_and_retrieval: bool
    folder_items: set = field(default_factory=set)
    extracted_collections: list = field(default_factory=list)
    external_bases: set = field(default_factory=set)


def _single_document(content, metadata) -> dict:
    return {'documents': [[content]], 'metadatas': [[metadata]]}


def _file_data_document(item: dict) -> dict:
    return _single_document(
        item.get('file', {}).get('data', {}).get('content'),
        item.get('file', {}).get('meta', {}),
    )


def _failure_label(item: dict, ctx: _SourceContext) -> str:
    """What a chat status may say about a failed item: its name, never its id, url or the error.

    An external knowledge base is only ever 'external knowledge base', since its
    configured name can say where it lives.
    """
    if item.get('id') in ctx.external_bases:
        return 'external knowledge base'
    return str(item.get('name') or item.get('type') or 'source')


async def _expand_folders(items: list, user, failed: list | None = None, labels: list | None = None) -> set:
    """Appends each readable folder's files to items (each folder once); returns their (type, id) pairs.

    Those pairs count as readable later, since access was checked on the folder
    and its files are limited to what its owner may pass on or the user may
    read themselves.
    A folder that cannot be read is skipped, and recorded in failed (with its
    label in labels) like an item that fails.
    """
    folder_items = set()
    expanded_folders = set()
    for item in items:
        if item.get('type') != 'folder' or not user:
            continue
        folder_id = item.get('id')
        if not folder_id or folder_id in expanded_folders:
            continue
        expanded_folders.add(folder_id)

        try:
            folder = await Folders.get_folder_by_id(folder_id)
            if folder and (user.role == 'admin' or await has_folder_access(user.id, folder, 'read', db=None)):
                files = await get_owner_accessible_folder_files(folder, reader=user)
                folder_items.update((entry.get('type'), entry.get('id')) for entry in files if isinstance(entry, dict))
                items.extend(files)
        except Exception as e:
            if failed is None:
                raise
            label = str(item.get('name') or 'folder')
            log.warning('get_sources_from_items: folder %s failed: %s', label, e)
            failed.append(f'{label}: {e}')
            if labels is not None:
                labels.append(label)
    return folder_items


async def _text_item(item: dict, ctx: _SourceContext):
    """Raw text, as attached during temporary chats or for web pages and YouTube."""
    if item.get('context') == 'full' and item.get('file'):
        return _file_data_document(item), []
    if item.get('collection_name'):
        return None, [item.get('collection_name')]
    if item.get('file'):
        return _file_data_document(item), []
    return _single_document(item.get('content'), {'file_id': item.get('id'), 'name': item.get('name')}), []


async def _note_item(item: dict, ctx: _SourceContext):
    """A note, once read access is checked: as for files and knowledge bases, a
    note in a folder the user may read counts as readable (#358)."""
    note = await Notes.get_note_by_id(item.get('id'))
    user = ctx.user
    if note and (
        user.role == 'admin'
        or note.user_id == user.id
        or await AccessGrants.has_access(user_id=user.id, resource_type='note', resource_id=note.id, permission='read')
        or ('note', note.id) in ctx.folder_items
    ):
        return _single_document(
            note.data.get('content', {}).get('md', ''),
            {'file_id': note.id, 'name': note.title},
        ), []
    return None, []


async def _chat_readable(chat, user) -> bool:
    """Owner or admin, a share grant, or read access to the chat's folder."""
    has_read_access = bool(chat and (user.role == 'admin' or chat.user_id == user.id))
    if chat and not has_read_access:
        has_read_access = await AccessGrants.has_access(
            user_id=user.id,
            resource_type='shared_chat',
            resource_id=chat.id,
            permission='read',
        )
    if chat and not has_read_access and chat.folder_id:
        folder = await Folders.get_folder_by_id(chat.folder_id)
        has_read_access = folder and await has_folder_access(user.id, folder, 'read', db=None)
    return has_read_access


async def _chat_item(item: dict, ctx: _SourceContext):
    """An attached chat, as its current branch of messages."""
    chat = await Chats.get_chat_by_id(item.get('id'))
    if not await _chat_readable(chat, ctx.user):
        return None, []
    messages_map = chat.chat.get('history', {}).get('messages', {})
    message_id = chat.chat.get('history', {}).get('currentId')
    if not (messages_map and message_id):
        return None, []
    message_history = '\n'.join(
        [
            f'#### {m.get("role", "user").capitalize()}\n{get_content_from_message(m) or ""}\n'
            for m in get_message_list(messages_map, message_id)
        ]
    )
    return _single_document(message_history, {'file_id': chat.id, 'name': chat.title}), []


async def _url_item(item: dict, ctx: _SourceContext):
    content, docs = await get_content_from_url(ctx.request, item.get('url'))
    if docs:
        return _single_document(content, {'url': item.get('url'), 'name': item.get('url')}), []
    return None, []


async def file_readable(file_object, file_id, user, folder_items: set) -> bool:
    return bool(
        file_object
        and (
            user.role == 'admin'
            or file_object.user_id == user.id
            or await has_access_to_file(file_id, 'read', user)
            or ('file', file_id) in folder_items
        )
    )


async def _file_item(item: dict, ctx: _SourceContext):
    """A file: its whole content in full-context mode, else its vector collection, once read access is checked."""
    if item.get('context') == 'full' or ctx.bypass_embedding_and_retrieval:
        if item.get('file', {}).get('data', {}).get('content', ''):
            # Manual full mode, from the chat file modal: the content travels with the item.
            return {
                'documents': [[item.get('file', {}).get('data', {}).get('content', '')]],
                'metadatas': [
                    [
                        {
                            'file_id': item.get('id'),
                            'name': item.get('name'),
                            **item.get('file').get('data', {}).get('metadata', {}),
                        }
                    ]
                ],
            }, []
        if item.get('id'):
            file_object = await Files.get_file_by_id(item.get('id'))
            if await file_readable(file_object, item.get('id'), ctx.user, ctx.folder_items):
                return _single_document(
                    file_object.data.get('content', ''),
                    {'file_id': item.get('id'), 'name': file_object.filename, 'source': file_object.filename},
                ), []
        return None, []

    # Chunked retrieval: the same read check before exposing the file's vector collection.
    file_id = item.get('id')
    if not file_id:
        return None, []
    if not BYPASS_RETRIEVAL_ACCESS_CONTROL:
        file_object = await Files.get_file_by_id(file_id)
        if not await file_readable(file_object, file_id, ctx.user, ctx.folder_items):
            return None, []
    return None, [f'{file_id}' if item.get('legacy') else f'file-{file_id}']


async def _knowledge_readable(knowledge_base, item: dict, user, folder_items: set) -> bool:
    return bool(
        knowledge_base
        and (
            user.role == 'admin'
            or knowledge_base.user_id == user.id
            or await AccessGrants.has_access(
                user_id=user.id,
                resource_type='knowledge',
                resource_id=knowledge_base.id,
                permission='read',
            )
            or ('collection', item.get('id')) in folder_items
        )
    )


async def _legacy_collection_names(knowledge_base, item: dict) -> list:
    """A legacy knowledge base's collection names, which the client supplies.

    They are checked against the knowledge base's own files, so one tenant
    can't name another's collections; with none valid, the knowledge base's
    own collection is used.
    """
    if BYPASS_RETRIEVAL_ACCESS_CONTROL:
        return item.get('collection_names', [])
    files = await Knowledges.get_files_by_id(knowledge_base.id)
    owned_names = {f'file-{f.id}' for f in files}
    owned_names.add(knowledge_base.id)
    valid_names = [n for n in (item.get('collection_names') or []) if n in owned_names]
    return valid_names if valid_names else [knowledge_base.id]


async def _collection_item(item: dict, ctx: _SourceContext):
    """A knowledge base: external retrieval, every file in full-context mode, or its collections to search."""
    knowledge_base = await Knowledges.get_knowledge_by_id(item.get('id'))
    if not await _knowledge_readable(knowledge_base, item, ctx.user, ctx.folder_items):
        return None, []

    if (knowledge_base.meta or {}).get('source') == 'external':
        ctx.external_bases.add(item.get('id'))
        query_result = await retrieve_external_knowledge(
            ctx.request,
            knowledge_base,
            queries=ctx.queries,
            count=ctx.k,
            user=ctx.user,
        )
        ctx.extracted_collections.append(knowledge_base.id)
        return query_result, []

    if item.get('context') == 'full' or ctx.bypass_embedding_and_retrieval:
        files = await Knowledges.get_files_by_id(knowledge_base.id)
        return {
            'documents': [[file.data.get('content', '') for file in files]],
            'metadatas': [[{'file_id': file.id, 'name': file.filename, 'source': file.filename} for file in files]],
        }, []

    if item.get('legacy'):
        return None, await _legacy_collection_names(knowledge_base, item)
    return None, [item['id']]


def _untyped_item(item: dict, ctx: _SourceContext):
    """Items without one of the known types: pre-fetched docs, web search results, raw collection names."""
    if item.get('docs'):
        # BYPASS_WEB_SEARCH_EMBEDDING_AND_RETRIEVAL
        return {
            'documents': [[doc.get('content') for doc in item.get('docs')]],
            'metadatas': [[doc.get('metadata') for doc in item.get('docs')]],
        }, []
    if item.get('type') == 'web_search' and item.get('collection_name'):
        # Trusted server-generated collection; authorized by
        # filter_accessible_collections (allowlists web-search-*).
        return None, [item['collection_name']]
    if item.get('collection_name'):
        if BYPASS_RETRIEVAL_ACCESS_CONTROL:
            return None, [item['collection_name']]
        log.debug(
            "get_sources_from_items: ignoring untrusted direct collection_name '%s' on item without type",
            item.get('collection_name'),
        )
    elif item.get('collection_names'):
        if BYPASS_RETRIEVAL_ACCESS_CONTROL:
            return None, list(item['collection_names'])
        log.debug('get_sources_from_items: ignoring untrusted direct collection_names on item without type')
    return None, []


_ITEM_SOURCES = {
    'text': _text_item,
    'note': _note_item,
    'chat': _chat_item,
    'url': _url_item,
    'file': _file_item,
    'collection': _collection_item,
}


async def _item_source(item: dict, ctx: _SourceContext):
    """(query result, collection names to search instead) for one item."""
    resolve = _ITEM_SOURCES.get(item.get('type'))
    if resolve is None:
        return _untyped_item(item, ctx)
    return await resolve(item, ctx)


async def _search_collections(item, collection_names, ctx: _SourceContext, embedding_function, full_context: bool):
    """Searches (or, with full_context, reads) the readable collections not already searched.

    Returns (query result or None, the collections searched), or None to skip the item.
    """
    collection_names = set(collection_names).difference(ctx.extracted_collections)
    if not collection_names:
        log.debug('skipping %s as it has already been extracted', item)
        return None

    # Filter out collections the user cannot read
    if ctx.user and (item.get('type'), item.get('id')) not in ctx.folder_items:
        collection_names = await filter_accessible_collections(collection_names, ctx.user)
        if not collection_names:
            log.debug('access denied for all collections in item %s', item)
            return None

    query_result = None
    try:
        if full_context:
            # Sync helper makes blocking VECTOR_DB_CLIENT calls;
            # offload so the async caller's event loop stays free.
            query_result = await asyncio.to_thread(get_all_items_from_collections, collection_names)
        else:
            query_result = await query_collection(
                ctx.request,
                collection_names=collection_names,
                queries=ctx.queries,
                embedding_function=embedding_function,
                k=ctx.k,
            )
    except Exception as e:
        log.exception(e)
    return query_result, collection_names


def _sources_from_results(query_results: list) -> list:
    """Each result with documents and metadatas as a source (with distances when the search returned them)."""
    sources = []
    for query_result in query_results:
        try:
            if 'documents' in query_result and 'metadatas' in query_result:
                source = {
                    'source': query_result['file'],
                    'document': query_result['documents'][0],
                    'metadata': query_result['metadatas'][0],
                }
                if 'distances' in query_result and query_result['distances']:
                    source['distances'] = query_result['distances'][0]
                if query_result.get('fallback'):
                    source['fallback'] = query_result['fallback']
                sources.append(source)
        except Exception as e:
            log.exception(e)
    return sources


async def get_sources_from_items(
    request,
    items,
    queries,
    embedding_function,
    k,
    reranking_function,
    k_reranker,
    r,
    hybrid_bm25_weight,
    hybrid_search,
    full_context=False,
    user: UserModel | None = None,
    failures: list | None = None,
):
    """The sources for the chat's items.

    failures, when given, is filled with a status-safe label for each item (or
    folder) that failed, also when the call then raises. Search and embedding
    errors inside _search_collections are not counted.
    """
    log.debug('items: %s %s %s %s %s', items, queries, embedding_function, reranking_function, full_context)

    ctx = _SourceContext(
        request=request,
        user=user,
        queries=queries,
        k=k,
        bypass_embedding_and_retrieval=await Config.get('rag.bypass_embedding_and_retrieval'),
    )
    items = list(items)
    query_results = []
    failed = []
    labels = failures if failures is not None else []
    ctx.folder_items = await _expand_folders(items, user, failed, labels)

    for item in items:
        # One attachment or knowledge base that fails (an external base
        # disabled or unreachable) must not lose every other's context (#351).
        try:
            query_result, collection_names = await _item_source(item, ctx)
            if query_result is None and collection_names:
                searched = await _search_collections(item, collection_names, ctx, embedding_function, full_context)
                if searched is None:
                    continue
                query_result, collection_names = searched
                ctx.extracted_collections.extend(collection_names)
        except Exception as e:
            label = item.get('name') or item.get('id') or item.get('url') or item.get('type')
            log.warning('get_sources_from_items: %s %s failed: %s', item.get('type'), label, e)
            failed.append(f'{label}: {e}')
            labels.append(_failure_label(item, ctx))
            continue

        if query_result:
            if 'data' in item:
                del item['data']
            query_results.append({**query_result, 'file': item})

    sources = _sources_from_results(query_results)
    # Nothing else answered: an empty list would read as "nothing relevant"
    # when a source could not be reached at all. (Search and embedding errors
    # inside _search_collections are still logged there and not counted here.)
    if failed and not sources:
        raise RuntimeError('Sources unavailable: ' + '; '.join(failed))
    return sources


def get_model_path(model: str, update_model: bool = False):
    # Construct huggingface_hub kwargs with local_files_only to return the snapshot path
    cache_dir = os.getenv('SENTENCE_TRANSFORMERS_HOME')

    local_files_only = not update_model

    if OFFLINE_MODE:
        local_files_only = True

    snapshot_kwargs = {
        'cache_dir': cache_dir,
        'local_files_only': local_files_only,
    }

    log.debug('model: %s', model)
    log.debug('snapshot_kwargs: %s', snapshot_kwargs)

    # Inspiration from upstream sentence_transformers
    if os.path.exists(model) or ('\\' in model or model.count('/') > 1) and local_files_only:
        # If fully qualified path exists, return input, else set repo_id
        return model
    elif '/' not in model:
        # Set valid repo_id for model short-name
        model = 'sentence-transformers' + '/' + model

    snapshot_kwargs['repo_id'] = model

    # Attempt to query the huggingface_hub library to determine the local path and/or to update
    try:
        model_repo_path = snapshot_download(**snapshot_kwargs)
        log.debug('model_repo_path: %s', model_repo_path)
        return model_repo_path
    except Exception as e:
        log.exception(f'Cannot determine model snapshot path: {e}')
        if OFFLINE_MODE:
            raise
        return model


class RerankCompressor(BaseDocumentCompressor):
    embedding_function: Any
    top_n: int
    reranking_function: Any
    r_score: float
    # Set when a configured reranker failed, to what scored instead: 'embedding'
    # (embedding similarity) or 'fused' (the retrievers' own order and scores).
    # Either is another scale from the reranker's (#503).
    fallback: str | None = None

    class Config:
        extra = 'forbid'
        arbitrary_types_allowed = True

    def compress_documents(
        self,
        documents: Sequence[Document],
        query: str,
        callbacks: Callbacks | None = None,
    ) -> Sequence[Document]:
        """Compress retrieved documents given the query context.

        Args:
            documents: The retrieved documents.
            query: The query context.
            callbacks: Optional callbacks to run during compression.

        Returns:
            The compressed documents.

        """
        return []

    async def acompress_documents(
        self,
        documents: Sequence[Document],
        query: str,
        callbacks: Callbacks | None = None,
    ) -> Sequence[Document]:
        reranking = self.reranking_function is not None

        scores = None
        if reranking:
            try:
                scores = await asyncio.to_thread(self.reranking_function, query, documents)
            except Exception as e:
                # A local reranker (CrossEncoder, ColBERT) raises where the external one
                # returns None; both fail over the same way, or the collection is dropped (#533).
                if strict():
                    raise
                log.warning('Reranker raised; falling back to embedding similarity: %s', e, exc_info=True)
                scores = None
            if scores is not None and len(scores) != len(documents):
                log.warning('Reranker returned %d scores for %d documents', len(scores), len(documents))
                scores = None
            if scores is None:
                if strict():
                    raise ValueError('the reranker did not score every candidate')
                # Score by embedding similarity instead, as when no reranker is configured, so a
                # failed rerank still gets top-k and the relevance threshold.
                log.warning('Reranking failed; ranking %d documents by embedding similarity instead', len(documents))
                self.fallback = 'embedding'
        if scores is None:
            from sentence_transformers import util as st_util

            try:
                query_embedding = await self.embedding_function(query, RAG_EMBEDDING_QUERY_PREFIX)
                doc_texts = [doc.page_content for doc in documents]
                document_embedding = await self.embedding_function(doc_texts, RAG_EMBEDDING_CONTENT_PREFIX)
                scores = st_util.cos_sim(query_embedding, document_embedding)[0]
            except Exception:
                if not reranking:
                    raise
                log.warning(
                    'Embedding similarity failed after a failed rerank; keeping the first %d documents', self.top_n
                )
                self.fallback = 'fused'
                return documents[: self.top_n]

        docs_with_scores = list(
            zip(
                documents,
                scores.tolist() if not isinstance(scores, list) else scores,
                strict=True,
            )
        )
        if self.r_score:
            docs_with_scores = [(d, s) for d, s in docs_with_scores if s >= self.r_score]

        result = sorted(docs_with_scores, key=operator.itemgetter(1), reverse=True)
        final_results = []
        for doc, doc_score in result[: self.top_n]:
            metadata = doc.metadata
            metadata['score'] = doc_score
            doc = Document(
                page_content=doc.page_content,
                metadata=metadata,
            )
            final_results.append(doc)
        return final_results
