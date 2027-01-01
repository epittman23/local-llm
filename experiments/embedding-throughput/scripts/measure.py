"""How fast the app embeds documents with each model, on this machine's CPU.

Run from apps/server with the backend's own environment, offline:

    HF_HUB_OFFLINE=1 .venv/bin/python ../../experiments/embedding-throughput/scripts/measure.py

The text is this repository's own guides, cut as the app cuts an upload
(1000 characters, 100 overlap), and embedded through the app's
get_embedding_function. Each model embeds the same chunks; the models take
turns, so a slow spell on the machine does not fall on one of them.
"""

import asyncio
import json
import os
import statistics
import subprocess
import sys
import time
from pathlib import Path

os.environ.setdefault('HF_HUB_OFFLINE', '1')
os.environ.setdefault('LLLM_SECRET_KEY', 'test-only-not-a-secret-0123456789abcdef0123456789abcdef')
os.environ.setdefault('DATABASE_URL', 'sqlite:////tmp/embedding-throughput.db')
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'apps/server'))

import sentence_transformers
import torch
import transformers
from langchain_text_splitters import RecursiveCharacterTextSplitter
from local_llm.config import RAG_EMBEDDING_QUERY_PREFIX
from local_llm.retrieval.utils import get_embedding_function
from local_llm.routers.retrieval import get_ef

# Qwen3's weights are stored as bfloat16 and load that way; float32 is the same model converted.
MODELS = [('BAAI/bge-m3', None), ('Qwen/Qwen3-Embedding-0.6B', None), ('Qwen/Qwen3-Embedding-0.6B', torch.float32)]
CHUNKS = int(os.environ.get('CHUNKS', '12'))
REPEATS = int(os.environ.get('REPEATS', '3'))
# 1 is the app's default (RAG_EMBEDDING_BATCH_SIZE).
BATCHES = [int(b) for b in os.environ.get('BATCHES', '1').split(',')]


def corpus() -> list[str]:
    text = '\n\n'.join((ROOT / 'docs/guides' / n).read_text() for n in ('sandbox.md', 'telemetry.md', 'desktop.md'))
    chunks = RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=100).split_text(text)
    step = len(chunks) // CHUNKS
    return chunks[::step][:CHUNKS]


async def main() -> None:
    chunks = corpus()
    models = {}
    for name, dtype in MODELS:
        ef = get_ef('', name)
        ef = ef.to(dtype) if dtype else ef
        models[name, str(next(ef.parameters()).dtype)] = ef
    runs: dict = {}
    for (name, _), ef in models.items():
        await get_embedding_function('', name, ef, '', '', 1)(chunks[:2])  # warm up
    for _ in range(REPEATS):
        for batch in BATCHES:
            for (name, dtype), ef in models.items():
                embed = get_embedding_function('', name, ef, '', '', batch)
                t = time.perf_counter()
                vectors = await embed(chunks)
                documents_s = time.perf_counter() - t
                assert len(vectors) == len(chunks) and len(vectors[0]) == 1024
                t = time.perf_counter()
                for n in range(4):
                    await embed(f'how long does a sandbox stay up when idle? {n}', RAG_EMBEDDING_QUERY_PREFIX)
                runs.setdefault((name, dtype, batch), []).append((documents_s, (time.perf_counter() - t) / 4))
    results = []
    for (name, dtype, batch), times in runs.items():
        rates = [len(chunks) / d for d, _ in times]
        tokens = sum(len(ids) for ids in models[name, dtype].tokenizer(chunks)['input_ids'])
        results.append(
            {
                'model': name,
                'batch': batch,
                'documents_per_s': [round(r, 2) for r in rates],
                'median_documents_per_s': round(statistics.median(rates), 2),
                'tokens': tokens,
                'median_query_ms': round(1000 * statistics.median(q for _, q in times)),
                'dtype': dtype,
            }
        )
    commit = subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    out = {
        'chunks': len(chunks),
        'characters': sum(map(len, chunks)),
        'text_at_commit': commit,
        'threads': torch.get_num_threads(),
        'turbo_off': Path('/sys/devices/system/cpu/intel_pstate/no_turbo').read_text().strip() == '1',
        'versions': {m.__name__: m.__version__ for m in (torch, sentence_transformers, transformers)},
        'results': results,
    }
    print(json.dumps(out, indent=1))


asyncio.run(main())
