"""The app's JSON codec is Python's own `json`, since orjson was removed on 2026-12-24.

Run from apps/server:

    python -m pytest tests/test_json_codec.py
"""

from __future__ import annotations

import json

import pytest

from local_llm.utils.json_codec import JSONCodec, dumps_bytes


def test_dumps_bytes_is_utf8_json_that_reads_back():
    data = {'text': 'naïve λ\u2028next', 'n': 1.5, 'items': [None, True]}
    encoded = dumps_bytes(data)
    assert isinstance(encoded, bytes)
    assert json.loads(encoded) == data


def test_a_line_separator_never_reaches_the_output_raw():
    """Raw, U+2028 would split an SSE frame read with `splitlines()`."""
    assert len(JSONCodec.dumps({'text': 'a\u2028b\u2029c\x85d'}).splitlines()) == 1


def test_what_json_cannot_write_is_refused():
    with pytest.raises(TypeError):
        dumps_bytes({'when': object()})
