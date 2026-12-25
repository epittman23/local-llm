"""What an external knowledge connection and its source may hold, by provider.

Run from apps/server:

    python -m pytest tests/test_external_knowledge_form.py
"""

from __future__ import annotations

import pytest
from fastapi import HTTPException

from local_llm.routers.knowledge import (
    ExternalKnowledgeConnectionForm,
    ExternalKnowledgeSourceForm,
    _get_external_connection_provider_and_config,
    _get_normalized_external_source,
)


def _source(**config):
    return ExternalKnowledgeSourceForm(type='collection', name=' docs ', config=config)


@pytest.mark.parametrize('provider', ['qdrant', 'pgvector'])
def test_a_connection_keeps_only_its_timeout(provider):
    form = ExternalKnowledgeConnectionForm(
        name='KB', provider=f' {provider.upper()} ', endpoint='http://v.invalid', config={'timeout': 7, 'db_name': 'x'}
    )
    assert _get_external_connection_provider_and_config(form) == (provider, {'timeout': 7})


def test_a_qdrant_source_may_name_its_vector_and_drops_table_fields():
    source = _get_normalized_external_source(
        _source(content_field=' payload.text ', vector_field='dense', table_name='t'), 'qdrant'
    )
    assert source.name == 'docs'
    assert source.config == {'content_field': 'payload.text', 'vector_field': 'dense'}


def test_a_qdrant_source_needs_no_vector_field():
    assert _get_normalized_external_source(_source(content_field='text'), 'qdrant').config == {'content_field': 'text'}


def test_a_pgvector_source_needs_a_vector_field():
    with pytest.raises(HTTPException) as refused:
        _get_normalized_external_source(_source(content_field='text', table_name='t'), 'pgvector')
    assert (refused.value.status_code, refused.value.detail) == (400, 'Vector field is required.')


def test_a_pgvector_source_keeps_its_table_fields():
    config = {'content_field': 'text', 'vector_field': 'v', 'table_name': 't', 'collection_field': 'c'}
    assert _get_normalized_external_source(_source(**config), 'pgvector').config == config
