"""The reasoning effort recorded with a benchmark result (benchmarks/evaluation/effort.py, #1264)."""

from __future__ import annotations

import pytest

from local_llm.benchmarks.evaluation.effort import (
    EFFORT_USED,
    MODEL_DEFAULT,
    PROVIDER_DEFAULT,
    effort_used,
    server_effort,
    with_effort,
)


@pytest.mark.parametrize(
    ('text', 'expected'),
    [
        ('arch: x\nreasoning effort: medium\nsamplers: n/a', 'medium'),
        ('arch: x\nreasoning effort: n/a', MODEL_DEFAULT),
        ('arch: x', None),
        (None, None),
    ],
)
def test_the_servers_default_is_read_from_its_recorded_configuration(text, expected):
    assert server_effort(text) == expected


@pytest.mark.parametrize(
    ('params', 'default', 'expected'),
    [
        ({'reasoning_effort': 'high', 'chat_template_kwargs': {'reasoning_effort': 'low'}}, 'medium', 'high'),
        ({'chat_template_kwargs': {'reasoning_effort': 'low'}}, 'medium', 'low'),
        ({'chat_template_kwargs': 'not a dict'}, 'medium', 'medium'),
        ({'reasoning_effort': 'none'}, 'medium', 'none'),
        ({EFFORT_USED: 'low'}, 'medium', 'low'),
        ({}, None, None),
        (None, None, None),
    ],
)
def test_a_requests_own_effort_wins_over_the_servers(params, default, expected):
    assert effort_used(params, default) == expected


def test_an_unknown_effort_is_left_out_rather_than_guessed():
    assert with_effort({'temperature': 0}, None) == {'temperature': 0}
    assert with_effort({'temperature': 0}, 'medium') == {'temperature': 0, EFFORT_USED: 'medium'}


def test_openrouters_reasoning_object_names_an_effort():
    named = with_effort({'reasoning': {'effort': 'high'}}, PROVIDER_DEFAULT)
    unnamed = with_effort({'reasoning': {'exclude': True}}, PROVIDER_DEFAULT)
    assert (named[EFFORT_USED], unnamed[EFFORT_USED]) == ('high', PROVIDER_DEFAULT)
