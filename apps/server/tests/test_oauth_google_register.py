"""Google sign-in registers its client, with the extra authorize parameters only when some are set.

Run from apps/server:

    python -m pytest tests/test_oauth_google_register.py
"""

import pytest
from authlib.integrations.starlette_client import OAuth

from local_llm import config


@pytest.mark.parametrize('params', [{}, {'hd': 'example.com', 'prompt': 'select_account'}])
def test_google_registers_with_the_authorize_params_that_are_set(monkeypatch, params):
    monkeypatch.setattr(config, 'OAUTH_PROVIDERS', {})
    monkeypatch.setattr(config, 'GOOGLE_CLIENT_ID', 'test-client')
    monkeypatch.setattr(config, 'GOOGLE_CLIENT_SECRET', 'test-secret')
    monkeypatch.setattr(config, 'GOOGLE_OAUTH_AUTHORIZE_PARAMS', params)

    config.load_oauth_providers()
    client = config.OAUTH_PROVIDERS['google']['register'](OAuth())

    assert client.name == 'google'
    assert client.client_id == 'test-client'
    assert client.authorize_params == (params or None)
