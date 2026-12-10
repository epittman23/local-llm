"""The host's power caps: reading what this boot applied, and fingerprinting them."""

from __future__ import annotations

import pytest

from local_llm.benchmarks.analysis.compare import differing, flags_of
from local_llm.benchmarks.serving import power_cap
from local_llm.benchmarks.serving.fingerprint import config_id, config_lines
from local_llm.benchmarks.serving.power_cap import UNCAPPED, HostCaps
from local_llm.benchmarks.serving.profiles import Overrides, ServingProfile, resolve


@pytest.fixture
def cap_file(tmp_path, monkeypatch):
    path = tmp_path / 'gpu-cap'
    monkeypatch.setenv('LLLM_GPU_CAP_FILE', str(path))
    return path


@pytest.fixture
def cpu(tmp_path, monkeypatch):
    root = tmp_path / 'cpu'
    root.mkdir()
    monkeypatch.setenv('LLLM_CPU_SYSFS', str(root))
    return root


def _write(root, name, value):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value)


def test_no_file_is_no_cap(cap_file):
    assert power_cap.applied_gpu_cap() is None


def test_a_written_cap_is_read(cap_file):
    cap_file.write_text('max_sm_mhz=1575\n')
    assert power_cap.applied_gpu_cap() == 1575


@pytest.mark.parametrize('text', ['', 'max_sm_mhz=\n', 'max_sm_mhz=fast\n', 'max_sm_mhz=0\n', 'other=1575\n'])
def test_a_malformed_file_is_no_cap(cap_file, text):
    cap_file.write_text(text)
    assert power_cap.applied_gpu_cap() is None


@pytest.mark.parametrize(
    ('name', 'value', 'off'),
    [
        ('intel_pstate/no_turbo', '1\n', True),
        ('intel_pstate/no_turbo', '0\n', False),
        ('cpufreq/boost', '0\n', True),
        ('cpufreq/boost', '1\n', False),
    ],
)
def test_cpu_turbo_is_read_from_the_cpus_own_setting(cpu, name, value, off):
    _write(cpu, name, value)
    assert power_cap.cpu_turbo_off() is off


def test_a_cpu_without_a_turbo_setting_reads_as_turbo_on(cpu):
    assert power_cap.cpu_turbo_off() is False


def test_host_caps_reads_both(cap_file, cpu):
    cap_file.write_text('max_sm_mhz=1575\n')
    _write(cpu, 'intel_pstate/no_turbo', '1\n')
    assert power_cap.host_caps() == HostCaps(gpu_max_sm_mhz=1575, cpu_turbo_off=True)


def _config():
    profile = ServingProfile(
        name='t', arch='moe', model_path='{LLAMA_MODELS}/m.gguf', alias='m', ctx=8192, threads=6, ngl=99
    )
    return resolve(profile, Overrides())


def test_no_cap_adds_no_line_and_keeps_the_id():
    config = _config()
    uncapped = config_lines(config, caps=UNCAPPED)
    assert len(uncapped) == 9
    assert config_id(config, uncapped) == config_id(config)


def test_a_cap_is_a_tenth_line_and_a_new_id():
    config = _config()
    capped = config_lines(config, caps=HostCaps(gpu_max_sm_mhz=1575))
    assert capped[:-1] == config_lines(config, caps=UNCAPPED)
    assert capped[-1] == 'gpu clock cap: 1575 MHz'
    assert config_id(config, capped) != config_id(config)
    assert config_id(config, capped) != config_id(config, config_lines(config, caps=HostCaps(gpu_max_sm_mhz=1600)))


def test_turbo_off_follows_the_gpu_line_and_changes_the_id():
    config = _config()
    gpu_only = config_lines(config, caps=HostCaps(gpu_max_sm_mhz=1575))
    both = config_lines(config, caps=HostCaps(gpu_max_sm_mhz=1575, cpu_turbo_off=True))
    assert both == [*gpu_only, 'cpu turbo: off']
    assert config_lines(config, caps=HostCaps(cpu_turbo_off=True))[-1] == 'cpu turbo: off'
    assert config_id(config, both) != config_id(config, gpu_only)


def test_compare_reports_a_capped_and_an_uncapped_run_as_differing():
    config = _config()
    capped = flags_of(config_lines(config, caps=HostCaps(gpu_max_sm_mhz=1575, cpu_turbo_off=True)))
    uncapped = flags_of(config_lines(config, caps=UNCAPPED))
    assert capped['gpu-cap'] == '1575 MHz'
    assert capped['cpu-turbo'] == 'off'
    assert 'gpu-cap' not in uncapped
    assert differing(capped, uncapped) == ['cpu-turbo', 'gpu-cap']


def test_prescreen_host_info_carries_the_caps(cap_file, cpu):
    from local_llm.benchmarks.prescreen.bench import host_info

    cap_file.write_text('max_sm_mhz=1575\n')
    _write(cpu, 'intel_pstate/no_turbo', '1\n')
    info = host_info('/nonexistent/nvidia-smi')
    assert info['gpu_clock_cap_mhz'] == 1575
    assert info['cpu_turbo_off'] is True
