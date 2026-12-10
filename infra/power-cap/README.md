# Power caps

Two caps for this machine (the HP OMEN 16 with an RTX 3060 Laptop GPU and
an i9-12900H), applied by root at every boot and after every resume:

- **GPU: an SM clock ceiling of 1575 MHz, about 100 W at peak.** The card
  refuses a wattage limit (`nvidia-smi -pl` is "not supported in current
  scope", because the laptop's platform power management owns the budget),
  so the cap is a clock ceiling calibrated to that draw.
- **CPU: turbo off.** Without it, llama-server's main thread holds one core
  at 4.9 GHz busy-waiting on CUDA, and the package sits at 85-97 °C.

The measurements behind both values are in
[docs/guides/llama-cpp.md](../../docs/guides/llama-cpp.md#power-caps).
The app records and fingerprints both caps
(`apps/server/local_llm/benchmarks/serving/power_cap.py`), so a run served
under them never shares a `config_id` with one served without them. Neither reaches
another OS on the machine: both live in the running Linux kernel and
driver.

| File | Installed as |
|---|---|
| `power-cap.conf` | `/etc/lllm/power-cap.conf`, the two settings (`MAX_SM_MHZ`, `CPU_TURBO`) |
| `lllm-power-cap` | `/usr/local/sbin/lllm-power-cap`, the script that applies them |
| `lllm-power-cap.service` | `/etc/systemd/system/lllm-power-cap.service`, run once at boot |
| `lllm-power-cap.sleep` | `/usr/lib/systemd/system-sleep/lllm-power-cap`, re-runs the script after a resume |

The script turns on persistence mode, locks the GPU clock, sets turbo, and
only then writes `/run/lllm/gpu-cap` (`max_sm_mhz=<n>`). The app reads that
file for the GPU cap, since a clock lock cannot be read back, and reads
`intel_pstate/no_turbo` for the CPU.

## Install

From the repository root, as one root step:

```bash
pkexec sh -c "install -D -m 644 $PWD/infra/power-cap/power-cap.conf /etc/lllm/power-cap.conf && install -m 755 $PWD/infra/power-cap/lllm-power-cap /usr/local/sbin/lllm-power-cap && install -m 755 $PWD/infra/power-cap/lllm-power-cap.sleep /usr/lib/systemd/system-sleep/lllm-power-cap && install -m 644 $PWD/infra/power-cap/lllm-power-cap.service /etc/systemd/system/lllm-power-cap.service && systemctl daemon-reload && systemctl enable --now lllm-power-cap.service"
```

The backend reads the caps afresh every time it starts a server, so it
needs no restart. A `llama-server` already being served when the caps go in
does: its run was recorded under the uncapped id. Stop it and Start again
from Benchmarks > Serve.

## Check

```bash
systemctl is-active lllm-power-cap.service
cat /run/lllm/gpu-cap /sys/devices/system/cpu/intel_pstate/no_turbo
```

These should print `active`, `max_sm_mhz=1575` and `1`. Benchmarks >
Serve's preview ends its configuration lines with `gpu clock cap: 1575 MHz`
and `cpu turbo: off`. After a suspend, check again: the sleep hook should
have re-applied both. That path has not been tested yet, so check the
unit's journal (`journalctl -t lllm-power-cap`) after the first one.

If someone runs `nvidia-smi -rgc` by hand, the GPU lock is gone but
`/run/lllm/gpu-cap` still says it is there until the next boot or resume.
A run's telemetry records the SM clock every interval, so an SM clock above
the ceiling shows it.

## Change a value

Edit `/etc/lllm/power-cap.conf`, then:

```bash
pkexec systemctl restart lllm-power-cap.service
```

To recalibrate the GPU ceiling, run the heaviest load (prompt processing on
a fully GPU-resident model) under a few ceilings and keep the highest one
whose peak draw stays under the target, with a few watts of margin for a
hot card. The guide's table shows how it was done.

## Remove

```bash
pkexec sh -c 'systemctl disable --now lllm-power-cap.service && rm -f /etc/systemd/system/lllm-power-cap.service /usr/local/sbin/lllm-power-cap /usr/lib/systemd/system-sleep/lllm-power-cap /etc/lllm/power-cap.conf && systemctl daemon-reload'
```

Stopping the unit resets the GPU clocks, removes `/run/lllm/gpu-cap` and
turns turbo back on. Persistence mode stays on until the next reboot.
