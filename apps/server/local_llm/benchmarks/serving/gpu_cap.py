"""benchmarks/serving/gpu_cap.py - the GPU clock cap this boot applied, if any.

The RTX 3060 Laptop GPU this project serves on refuses a wattage limit
(`nvidia-smi -pl` is "not supported in current scope": the laptop's platform
power management owns the budget), so the global ~100 W cap is a ceiling on
the SM clock instead, calibrated to that draw (docs/guides/llama-cpp.md, "GPU
power cap"). Setting it needs root, so the app never sets it: the host's
`lllm-gpu-cap` systemd unit (infra/gpu-cap/) locks the clock at every boot and
resume and, only once the lock has succeeded, writes the ceiling to
CAP_FILE. `/run` is a tmpfs cleared at boot, so the file says what this boot
applied, never merely what is configured.

The app reads it to record and fingerprint the cap (fingerprint.py), so a run
served under it is never compared with one served without it.
"""

from __future__ import annotations

import logging
import os

log = logging.getLogger(__name__)

#: Written by infra/gpu-cap/lllm-gpu-cap. LLLM_GPU_CAP_FILE overrides it,
#: for tests and for a host that keeps it elsewhere.
CAP_FILE = '/run/lllm/gpu-cap'

#: The key the file holds: `max_sm_mhz=<integer>`.
KEY = 'max_sm_mhz'


def cap_file() -> str:
    return os.environ.get('LLLM_GPU_CAP_FILE') or CAP_FILE


def applied_cap(path: str | None = None) -> int | None:
    """The SM clock ceiling in MHz this boot applied, or None for no cap.

    A missing file is the ordinary uncapped case. An unreadable or malformed
    one is logged and also reads as None: the file is only written after a
    successful lock, so a file that does not parse is not evidence of a cap.
    """
    path = path or cap_file()
    try:
        with open(path) as fh:
            text = fh.read()
    except FileNotFoundError:
        return None
    except OSError:
        log.warning('could not read the GPU cap file %s; recording no cap', path, exc_info=True)
        return None
    for line in text.splitlines():
        key, sep, value = line.partition('=')
        if sep and key.strip() == KEY:
            try:
                mhz = int(value.strip())
            except ValueError:
                break
            if mhz > 0:
                return mhz
            break
    log.warning('the GPU cap file %s holds no positive %s; recording no cap', path, KEY)
    return None
