"""The app-wide JSON codec: stdlib ``json``, and engineio's codec for socket.io.

For the modules that import ``JSONCodec``, the implementation is chosen here.
"""

from __future__ import annotations

import json as stdlib_json

from engineio import json as engineio_json

# ``JSONCodec.dumps`` / ``JSONCodec.loads`` / ``JSONCodec.JSONDecodeError``.
JSONCodec = stdlib_json
# Codec handed to the socket.io/engineio managers.
SOCKETIO_JSON = engineio_json


def dumps_bytes(obj) -> bytes:
    """JSON as UTF-8 bytes."""
    return stdlib_json.dumps(obj).encode('utf-8')
