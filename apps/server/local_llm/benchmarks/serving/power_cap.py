"""benchmarks/serving/power_cap.py - the host's power caps, as this boot applied them.

Two caps, both set by the host's `lllm-power-cap` systemd unit
(infra/power-cap/) at boot and after every resume, because setting either
needs root and the app runs unprivileged:

- **GPU**: the RTX 3060 Laptop GPU refuses a wattage limit (`nvidia-smi -pl`
  is "not supported in current scope": the laptop's platform power management
  owns the budget), so the ~100 W cap is a ceiling on the SM clock instead.
  A clock lock cannot be read back, so the unit writes the ceiling to
  GPU_CAP_FILE only once the lock has succeeded. `/run` is a tmpfs cleared at
  boot, so the file says what this boot applied, never merely what is
  configured.
- **CPU**: turbo off. Read straight from the CPU's own setting
  (`intel_pstate/no_turbo`, or `cpufreq/boost`), so it records the truth
  whoever set it.

The app reads both to record and fingerprint them (fingerprint.py), so a run
served under a cap never shares a config_id with one served without it.
They are read afresh at every Serve start, preview, Tune prediction and
pre-screen start. The calibration is in docs/guides/llama-cpp.md, "Power caps".
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from pathlib import Path

log = logging.getLogger(__name__)

#: Written by infra/power-cap/lllm-power-cap. LLLM_GPU_CAP_FILE overrides it,
#: for tests and for a host that keeps it elsewhere.
GPU_CAP_FILE = '/run/lllm/gpu-cap'

#: The key that file holds: `max_sm_mhz=<integer>`.
KEY = 'max_sm_mhz'

#: The CPU's sysfs root. LLLM_CPU_SYSFS overrides it, for tests.
CPU_SYSFS = '/sys/devices/system/cpu'


@dataclass(frozen=True)
class HostCaps:
    """The caps a run is served under. The default is no cap at all."""

    gpu_max_sm_mhz: int | None = None
    cpu_turbo_off: bool = False


UNCAPPED = HostCaps()


def gpu_cap_file() -> str:
    return os.environ.get('LLLM_GPU_CAP_FILE') or GPU_CAP_FILE


def applied_gpu_cap(path: str | None = None) -> int | None:
    """The SM clock ceiling in MHz this boot applied, or None for no cap.

    A missing file is the ordinary uncapped case. An unreadable or malformed
    one is logged and also reads as None: the file is only written after a
    successful lock, so a file that does not parse is not evidence of a cap.
    """
    path = path or gpu_cap_file()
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


def cpu_turbo_off(root: str | None = None) -> bool:
    """Whether CPU turbo is off right now.

    intel_pstate's `no_turbo` is 1 when turbo is off; acpi-cpufreq's `boost`
    is 0. A host with neither (or one that cannot be read) reads as turbo on,
    the uncapped case.
    """
    base = Path(root or os.environ.get('LLLM_CPU_SYSFS') or CPU_SYSFS)
    for name, off in (('intel_pstate/no_turbo', '1'), ('cpufreq/boost', '0')):
        try:
            return (base / name).read_text().strip() == off
        except OSError:
            continue
    return False


def host_caps() -> HostCaps:
    """Both caps as they stand now."""
    return HostCaps(gpu_max_sm_mhz=applied_gpu_cap(), cpu_turbo_off=cpu_turbo_off())
