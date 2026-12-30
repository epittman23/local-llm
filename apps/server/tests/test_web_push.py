"""A push message is encrypted as RFC 8291 says, signed as RFC 8292 says, and sent to push services only.

Run from apps/server:

    python -m pytest tests/test_web_push.py
"""

import asyncio
import json
import stat

import jwt
import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from local_llm.utils import web_push

APPLE = 'https://web.push.apple.com/abc'
# Without its cache, so a test's key is its own.
make_key = web_push.server_key.__wrapped__


@pytest.fixture(autouse=True)
def own_key(tmp_path, monkeypatch):
    key = make_key(str(tmp_path / 'push'))
    monkeypatch.setattr(web_push, 'server_key', lambda: key)
    return key


def _private(value: str) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(web_push.b64url_decode(value), 'big'), ec.SECP256R1())


def test_the_published_example_of_rfc_8291():
    # RFC 8291, section 5 and appendix A.
    body = web_push.encrypt(
        b'When I grow up, I want to be a watermelon',
        'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        'BTBZMqHH6r4Tts7J_aSIgg',
        salt=web_push.b64url_decode('DGv6ra1nlYgDCS1FRnbzlw'),
        sender_key=_private('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
    )
    assert web_push.b64url_encode(body) == (
        'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95b'
        'Qpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
    )


def _decrypt(body: bytes, device: ec.EllipticCurvePrivateKey, auth: bytes) -> bytes:
    """What the device does, written apart from the code under test."""
    salt, sender = body[:16], body[21:86]
    mine = device.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    shared = device.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), sender))

    def derive(salt, secret, info, length):
        return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(secret)

    secret = derive(auth, shared, b'WebPush: info\0' + mine + sender, 32)
    key = derive(salt, secret, b'Content-Encoding: aes128gcm\0', 16)
    nonce = derive(salt, secret, b'Content-Encoding: nonce\0', 12)
    return AESGCM(key).decrypt(nonce, body[86:], None).rstrip(b'\x02')


def _device():
    key, auth = ec.generate_private_key(ec.SECP256R1()), b'0123456789abcdef'
    point = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return key, auth, web_push.b64url_encode(point), web_push.b64url_encode(auth)


def test_a_sent_message_is_signed_for_its_service_and_follows_no_redirect(monkeypatch, own_key):
    sent = {}

    class Response:
        status = 201

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

    class Session(Response):
        def __init__(self, **kwargs):
            sent['session'] = kwargs

        def post(self, url, **kwargs):
            sent.update(url=url, **kwargs)
            return Response()

    monkeypatch.setattr(web_push.aiohttp, 'ClientSession', Session)
    device, secret, p256dh, auth = _device()
    status = asyncio.run(
        web_push.send(APPLE, p256dh, auth, {'body': 'hi'}, contact='https://laptop.example.ts.net', topic='t')
    )

    assert status == 201
    assert sent['url'] == APPLE
    assert sent['allow_redirects'] is False
    assert sent['session']['timeout'].total == web_push.SEND_TIMEOUT_SECONDS
    assert json.loads(_decrypt(sent['data'], device, secret)) == {'body': 'hi'}
    token = sent['headers']['Authorization'].split('t=')[1].split(',')[0]
    claims = jwt.decode(token, own_key.public_key(), algorithms=['ES256'], audience='https://web.push.apple.com')
    assert claims['sub'] == 'https://laptop.example.ts.net'


def test_no_contact_is_named_without_an_https_address():
    token = web_push.authorization(APPLE, '').split('t=')[1].split(',')[0]
    assert 'sub' not in jwt.decode(token, options={'verify_signature': False})


@pytest.mark.parametrize(
    'endpoint',
    [
        'https://fcm.googleapis.com/fcm/send/abc',
        'https://web.push.apple.com/QGk',
        'https://updates.push.services.mozilla.com/wpush/v2/abc',
        'https://wns2-by3p.notify.windows.com/w/?token=abc',
    ],
)
def test_the_known_push_services_are_accepted(endpoint):
    assert web_push.check_endpoint(endpoint) == endpoint


@pytest.mark.parametrize(
    'endpoint',
    [
        'http://web.push.apple.com/abc',
        'https://127.0.0.1/abc',
        'https://example.com/abc',
        'https://web.push.apple.com.example.com/abc',
        'https://evilnotify.windows.com/abc',
        'https://web.push.apple.com@127.0.0.1/abc',
        'https://user@web.push.apple.com/abc',
        'https://web.push.apple.com:8443/abc',
        'https://web.push.apple.com\\@127.0.0.1/abc',
        'https://web.push.apple.com:x/abc',
        '',
    ],
)
def test_any_other_address_is_refused(endpoint):
    with pytest.raises(ValueError):
        web_push.check_endpoint(endpoint)


def test_a_refused_address_is_never_posted_to(monkeypatch):
    monkeypatch.setattr(web_push.aiohttp, 'ClientSession', lambda **kwargs: pytest.fail('a request was made'))
    _, _, p256dh, auth = _device()
    with pytest.raises(ValueError):
        asyncio.run(web_push.send('https://127.0.0.1/', p256dh, auth, {}, contact='', topic='t'))


def test_keys_must_be_a_point_and_a_16_byte_secret():
    _, _, p256dh, auth = _device()
    web_push.check_keys(p256dh, auth)
    for bad in ((p256dh, 'c2hvcnQ'), ('AAAA', auth), (p256dh, '!!')):
        with pytest.raises(ValueError):
            web_push.check_keys(*bad)


def test_the_signing_key_is_kept_and_readable_by_the_backend_only(tmp_path):
    folder = tmp_path / 'kept'
    first, second = make_key(str(folder)), make_key(str(folder))
    assert first.private_numbers() == second.private_numbers()
    assert stat.S_IMODE((folder / 'vapid.pem').stat().st_mode) == 0o600
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700
    assert [p.name for p in folder.iterdir()] == ['vapid.pem']
