"""Sending a Web Push message: encrypted to one device (RFC 8291) and signed as this server (RFC 8292, VAPID).

Written on `cryptography` and `PyJWT`, which the backend already has. The
push service (Apple's, Google's, Mozilla's or Microsoft's) sees which device,
when, how large and this app's address, not what the message says.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import time
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import aiohttp
import jwt
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from local_llm.env import DATA_DIR

log = logging.getLogger(__name__)

SEND_TIMEOUT_SECONDS = 10
#: How long a push service keeps an alert for a phone that is off. A day-old "reply is ready" is noise.
TTL_SECONDS = 4 * 60 * 60
#: RFC 8292 allows 24 h at most.
TOKEN_LIFETIME_SECONDS = 12 * 60 * 60
RECORD_SIZE = 4096
#: One record holds this much text beside its padding byte and its tag.
MAX_PAYLOAD_BYTES = RECORD_SIZE - 17

#: The services browsers use. The server posts to an address a client gives it, so to no other host.
PUSH_HOSTS = ('fcm.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com')
PUSH_HOST_SUFFIXES = ('.push.apple.com', '.push.services.mozilla.com', '.notify.windows.com')


def b64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b'=').decode()


def b64url_decode(value: str) -> bytes:
    return base64.b64decode(value + '=' * (-len(value) % 4), altchars=b'-_', validate=True)


def check_endpoint(endpoint: str) -> str:
    """The endpoint, if it is an address of a known push service. ValueError otherwise."""
    try:
        parts = urlsplit(endpoint)
        host, port = (parts.hostname or '').lower(), parts.port
    except ValueError:
        raise ValueError('Not a push service address') from None
    known = host in PUSH_HOSTS or host.endswith(PUSH_HOST_SUFFIXES)
    # The host as written, so two URL parsers cannot read the address differently.
    if (
        parts.scheme != 'https'
        or not known
        or port not in (None, 443)
        or parts.netloc.lower() not in (host, f'{host}:443')
        or len(endpoint) > 2048
        or any(char.isspace() or char == '\\' for char in endpoint)
    ):
        raise ValueError('Not a push service address')
    return endpoint


def check_keys(p256dh: str, auth: str) -> None:
    """ValueError unless these are a P-256 public key and a 16-byte secret."""
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), b64url_decode(p256dh))
    if len(b64url_decode(auth)) != 16:
        raise ValueError('The auth secret must be 16 bytes')


def _public_bytes(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def _hkdf(salt: bytes, secret: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(secret)


def encrypt(
    plaintext: bytes,
    p256dh: str,
    auth: str,
    *,
    salt: bytes | None = None,
    sender_key: ec.EllipticCurvePrivateKey | None = None,
) -> bytes:
    """The `aes128gcm` body of RFC 8291, as one record. `salt` and `sender_key` are given only by the RFC's example."""
    if len(plaintext) > MAX_PAYLOAD_BYTES:
        raise ValueError('The message is too long for one push record')
    salt = salt or os.urandom(16)
    sender_key = sender_key or ec.generate_private_key(ec.SECP256R1())
    device_bytes = b64url_decode(p256dh)
    device_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), device_bytes)
    sender_bytes = _public_bytes(sender_key.public_key())

    shared = sender_key.exchange(ec.ECDH(), device_key)
    secret = _hkdf(b64url_decode(auth), shared, b'WebPush: info\x00' + device_bytes + sender_bytes, 32)
    content_key = _hkdf(salt, secret, b'Content-Encoding: aes128gcm\x00', 16)
    nonce = _hkdf(salt, secret, b'Content-Encoding: nonce\x00', 12)

    header = salt + RECORD_SIZE.to_bytes(4, 'big') + bytes([len(sender_bytes)]) + sender_bytes
    # 0x02 marks the last record.
    return header + AESGCM(content_key).encrypt(nonce, plaintext + b'\x02', None)


@lru_cache(maxsize=1)
def server_key(directory: str = str(Path(DATA_DIR) / 'push')) -> ec.EllipticCurvePrivateKey:
    """This server's signing key, made on first use. A new key ends every device's subscription, so it is kept."""
    folder = Path(directory)
    path = folder / 'vapid.pem'
    if not path.exists():
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        pem = ec.generate_private_key(ec.SECP256R1()).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        draft = folder / f'.vapid-{os.getpid()}-{os.urandom(4).hex()}.pem'
        with os.fdopen(os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as file:
            file.write(pem)
        try:
            # Complete or absent, and the first of two workers wins.
            os.link(draft, path)
        except FileExistsError:
            pass
        finally:
            draft.unlink()
    key = serialization.load_pem_private_key(path.read_bytes(), password=None)
    if not isinstance(key, ec.EllipticCurvePrivateKey):
        raise ValueError(f'{path} is not an elliptic curve key')
    return key


def public_key() -> str:
    """What a browser needs to subscribe to this server."""
    return b64url_encode(_public_bytes(server_key().public_key()))


def authorization(endpoint: str, contact: str) -> str:
    """The VAPID header: this server's signature for that push service, and the app's address as its contact."""
    parts = urlsplit(endpoint)
    claims = {'aud': f'{parts.scheme}://{parts.netloc}', 'exp': int(time.time()) + TOKEN_LIFETIME_SECONDS}
    if contact.startswith('https://'):
        claims['sub'] = contact
    return f'vapid t={jwt.encode(claims, server_key(), algorithm="ES256")}, k={public_key()}'


async def send(endpoint: str, p256dh: str, auth: str, message: dict, *, contact: str, topic: str) -> int:
    """Post one message and return the push service's status. Follows no redirect."""
    check_endpoint(endpoint)
    headers = {
        'Authorization': authorization(endpoint, contact),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'TTL': str(TTL_SECONDS),
        'Urgency': 'high',
        # A later alert about the same chat replaces one not yet delivered.
        'Topic': topic,
    }
    body = encrypt(json.dumps(message).encode(), p256dh, auth)
    timeout = aiohttp.ClientTimeout(total=SEND_TIMEOUT_SECONDS)
    async with (
        aiohttp.ClientSession(timeout=timeout, trust_env=True) as session,
        session.post(endpoint, data=body, headers=headers, allow_redirects=False) as response,
    ):
        if response.status >= 400 and response.status not in (404, 410):
            log.warning('%s refused a push: %s', urlsplit(endpoint).hostname, response.status)
        return response.status
