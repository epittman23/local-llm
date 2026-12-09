"""The GPU clock cap: reading what the host applied, and fingerprinting it."""

from __future__ import annotations

import pytest

from local_llm.benchmarks.analysis.compare import differing, flags_of
from local_llm.benchmarks.serving import gpu_cap
from local_llm.benchmarks.serving.fingerprint import config_id, config_lines
from local_llm.benchmarks.serving.profiles import Overrides, ServingProfile, resolve


@pytest.fixture
def cap_file(tmp_path, monkeypatch):
    path = tmp_path / 'gpu-cap'
    monkeypatch.setenv('LLLM_GPU_CAP_FILE', str(path))
    return path


def test_no_file_is_no_cap(cap_file):
    assert gpu_cap.applied_cap() is None


def test_a_written_cap_is_read(cap_file):
    cap_file.write_text('max_sm_mhz=1575\n')
    assert gpu_cap.applied_cap() == 1575


@pytest.mark.parametrize('text', ['', 'max_sm_mhz=\n', 'max_sm_mhz=fast\n', 'max_sm_mhz=0\n', 'other=1575\n'])
def test_a_malformed_file_is_no_cap(cap_file, text):
    cap_file.write_text(text)
    assert gpu_cap.applied_cap() is None


def _config():
    profile = ServingProfile(
        name='t', arch='moe', model_path='{LLAMA_MODELS}/m.gguf', alias='m', ctx=8192, threads=6, ngl=99
    )
    return resolve(profile, Overrides())


def test_no_cap_adds_no_line_and_keeps_the_id():
    config = _config()
    uncapped = config_lines(config, gpu_cap=None)
    assert len(uncapped) == 9
    assert config_id(config, uncapped) == config_id(config)


def test_a_cap_is_a_tenth_line_and_a_new_id():
    config = _config()
    capped = config_lines(config, gpu_cap=1575)
    assert capped[:-1] == config_lines(config, gpu_cap=None)
    assert capped[-1] == 'gpu clock cap: 1575 MHz'
    assert config_id(config, capped) != config_id(config)
    assert config_id(config, capped) != config_id(config, config_lines(config, gpu_cap=1600))


def test_compare_reports_a_capped_and_an_uncapped_run_as_differing():
    config = _config()
    capped = flags_of(config_lines(config, gpu_cap=1575))
    uncapped = flags_of(config_lines(config, gpu_cap=None))
    assert capped['gpu-cap'] == '1575 MHz'
    assert 'gpu-cap' not in uncapped
    assert differing(capped, uncapped) == ['gpu-cap']


def test_prescreen_host_info_carries_the_cap(cap_file):
    from local_llm.benchmarks.prescreen.bench import host_info

    cap_file.write_text('max_sm_mhz=1575\n')
    assert host_info('/nonexistent/nvidia-smi')['gpu_clock_cap_mhz'] == 1575
