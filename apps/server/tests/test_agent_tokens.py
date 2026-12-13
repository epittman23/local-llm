"""The agent token service (utils/agent_tokens.py) and its client (scripts/agent-account/agent-token).

The service runs on a real unix socket in a temporary directory, with a dict
standing in for Redis, and the client talks to it as an agent would. Pinned:

- a minted token is the agent's, lives exactly AGENT_TOKEN_MAX, carries its
  session, and passes the backend's own checks; revoking the session refuses
  every token it was given, and nothing else;
- a peer whose uid is not allowed gets nothing, and requests that are not
  one JSON object for a well-formed session are refused;
- the client writes the token to a private file, prints only the path,
  reuses a token with time left, sweeps the files of ended sessions, and
  removes the file when it revokes;
- a subagent may not mint, revoke or drive the backend, the main agent may;
- the session-start hook hands the session id to later commands;
- the backend is stopped only by the session that started it.

Run from apps/server:

    python -m pytest tests/test_agent_tokens.py
"""

from __future__ import annotations

import asyncio
import importlib.machinery
import importlib.util
import io
import json
import os
import shutil
import socket
import stat
import subprocess
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from local_llm.env import REDIS_KEY_PREFIX
from local_llm.utils import agent_tokens
from local_llm.utils.agent_account import AGENT_TOKEN_MAX, AGENT_USER_ID, token_allowed_for_user
from local_llm.utils.auth import SESSION_SECRET, decode_token, is_valid_token

CLIENT_PATH = Path(__file__).resolve().parents[3] / 'scripts' / 'agent-account' / 'agent-token'


def _load_client():
    loader = importlib.machinery.SourceFileLoader('agent_token_client', str(CLIENT_PATH))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


client = _load_client()
REAL_ASK_SERVICE = client.ask_service


class FakeRedis:
    def __init__(self):
        self.store: dict = {}
        self.ttl: dict = {}

    async def get(self, key):
        return self.store.get(key)

    async def set(self, key, value, ex=None):
        self.store[key] = value
        self.ttl[key] = ex

    async def sadd(self, key, member):
        self.store.setdefault(key, set()).add(member.encode())

    async def smembers(self, key):
        return set(self.store.get(key, set()))

    async def expire(self, key, seconds):
        self.ttl[key] = seconds

    async def delete(self, key):
        self.store.pop(key, None)


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture
def runtime(monkeypatch):
    """A short private runtime directory (unix socket paths are limited to 108 bytes)."""
    directory = tempfile.mkdtemp(prefix='lllm-at-', dir='/tmp')
    monkeypatch.setenv('XDG_RUNTIME_DIR', directory)
    monkeypatch.delenv('LLLM_AGENT_TOKEN_SOCKET', raising=False)
    yield Path(directory)
    shutil.rmtree(directory, ignore_errors=True)


@pytest.fixture
def redis():
    return FakeRedis()


@pytest.fixture
def service(redis):
    return agent_tokens.TokenService(SESSION_SECRET, redis, REDIS_KEY_PREFIX, {os.getuid()})


def _with_server(service, path, work):
    """Serve on `path` while `work` (a blocking client call) runs in a thread."""

    async def scenario():
        agent_tokens.prepare_socket_dir(path)
        task = asyncio.create_task(agent_tokens.serve(service, path))
        for _ in range(100):
            if path.exists():
                break
            await asyncio.sleep(0.01)
        try:
            return await asyncio.to_thread(work)
        finally:
            task.cancel()

    return _run(scenario())


# --- the service ----------------------------------------------------------------


def test_a_minted_token_is_the_agents_and_passes_the_backends_checks(service, redis):
    out = _run(service.mint('sess-1'))
    claims = decode_token(out['token'])
    assert claims['id'] == AGENT_USER_ID and claims['typ'] == 'agent' and claims['sid'] == 'sess-1'
    assert claims['exp'] - claims['iat'] == AGENT_TOKEN_MAX.total_seconds() == out['expires_at'] - claims['iat']
    assert token_allowed_for_user(claims)
    assert _run(is_valid_token(claims, redis))


def test_revoking_a_session_refuses_all_its_tokens_and_no_others(service, redis):
    first, second = _run(service.mint('sess-a')), _run(service.mint('sess-a'))
    other = _run(service.mint('sess-b'))
    assert _run(service.revoke('sess-a')) == {'revoked': 2}
    for out in (first, second):
        assert not _run(is_valid_token(decode_token(out['token']), redis))
    assert _run(is_valid_token(decode_token(other['token']), redis))
    marker = f'{REDIS_KEY_PREFIX}:auth:token:{decode_token(first["token"])["jti"]}:revoked'
    assert redis.ttl[marker] >= AGENT_TOKEN_MAX.total_seconds()
    assert _run(service.revoke('sess-a')) == {'revoked': 0}


@pytest.mark.parametrize(
    'request_',
    [
        {'op': 'mint', 'session': '../../etc'},
        {'op': 'mint', 'session': ''},
        {'op': 'mint'},
        {'op': 'drop', 'session': 'sess-1'},
    ],
)
def test_bad_requests_are_refused(service, request_):
    assert _run(service.answer(request_))['ok'] is False


def test_a_redis_failure_is_an_answer_not_a_dropped_connection(service, redis):
    async def broken(*_a, **_k):
        raise ConnectionError('refused')

    redis.sadd = broken
    out = _run(service.answer({'op': 'mint', 'session': 'sess-1'}))
    assert out['ok'] is False and 'Redis' in out['error']


def test_the_client_gets_a_token_over_the_socket(runtime, service):
    path = agent_tokens.socket_path()
    assert path == runtime / 'lllm-agent' / 'tokens.sock'
    out = _with_server(service, path, lambda: client.ask_service({'op': 'mint', 'session': 'sess-1'}))
    assert out['ok'] and decode_token(out['token'])['sid'] == 'sess-1'
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700


def test_a_peer_with_another_uid_gets_nothing(runtime, redis):
    service = agent_tokens.TokenService(SESSION_SECRET, redis, REDIS_KEY_PREFIX, {os.getuid() + 1})
    with pytest.raises(client.AgentTokenError, match='may not ask'):
        _with_server(service, agent_tokens.socket_path(), lambda: client.ask_service({'op': 'mint', 'session': 's'}))
    assert redis.store == {}


def test_a_refusal_sent_before_the_request_is_still_read(runtime, redis, monkeypatch):
    """The service answers a refused peer without reading, and closes; the client's write may then fail."""

    class LateSocket(socket.socket):
        def sendall(self, data, flags=0):
            time.sleep(0.2)
            raise BrokenPipeError(32, 'Broken pipe')

    monkeypatch.setattr(client.socket, 'socket', LateSocket)
    service = agent_tokens.TokenService(SESSION_SECRET, redis, REDIS_KEY_PREFIX, {os.getuid() + 1})
    with pytest.raises(client.AgentTokenError, match='may not ask'):
        _with_server(service, agent_tokens.socket_path(), lambda: client.ask_service({'op': 'mint', 'session': 's'}))


def test_garbage_on_the_socket_is_refused(runtime, service):
    path = agent_tokens.socket_path()

    def send_garbage():
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.connect(str(path))
            sock.sendall(b'not json\n')
            return json.loads(sock.makefile().readline())

    assert _with_server(service, path, send_garbage)['ok'] is False


def test_peer_uid_of_something_that_is_not_a_socket():
    assert agent_tokens.peer_uid(None) is None


def test_allowed_uids_default_to_the_service_user(monkeypatch):
    monkeypatch.delenv('LLLM_AGENT_TOKEN_UIDS', raising=False)
    assert agent_tokens.allowed_uids_from_env() == {os.getuid()}
    monkeypatch.setenv('LLLM_AGENT_TOKEN_UIDS', '1001, 1002')
    assert agent_tokens.allowed_uids_from_env() == {1001, 1002}


def test_runtime_dir_without_xdg(monkeypatch):
    monkeypatch.delenv('XDG_RUNTIME_DIR', raising=False)
    assert agent_tokens.runtime_dir() == Path(f'/run/user/{os.getuid()}/lllm-agent')


def test_main_refuses_a_short_key_and_serves_with_a_good_one(monkeypatch, runtime):
    monkeypatch.setenv('LLLM_SECRET_KEY', 'short')
    with pytest.raises(SystemExit):
        agent_tokens.main()

    served = []

    def fake_run(coro):
        served.append(coro)
        coro.close()

    monkeypatch.setenv('LLLM_SECRET_KEY', 'k' * 40)
    monkeypatch.setattr(agent_tokens.asyncio, 'run', fake_run)
    assert agent_tokens.main() == 0
    assert len(served) == 1 and (runtime / 'lllm-agent').is_dir()


# --- the client -----------------------------------------------------------------


def _fake_service(monkeypatch, redis):
    """The client's request answered in-process by a real TokenService."""
    service = agent_tokens.TokenService(SESSION_SECRET, redis, REDIS_KEY_PREFIX, {os.getuid()})
    calls = []

    def ask(request, timeout=5.0):
        calls.append(request['op'])
        out = _run(service.answer(request))
        if not out['ok']:
            raise client.AgentTokenError(out['error'])
        return out

    monkeypatch.setattr(client, 'ask_service', ask)
    return calls


def test_mint_writes_a_private_file_and_prints_only_its_path(runtime, monkeypatch, redis, capsys):
    calls = _fake_service(monkeypatch, redis)
    assert client.main(['--session', 'sess-1', 'mint']) == 0
    printed = capsys.readouterr().out
    path = client.token_path('sess-1')
    token = path.read_text()
    assert str(path) in printed and token not in printed
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    assert decode_token(token)['sid'] == 'sess-1'

    assert client.main(['--session', 'sess-1', 'mint']) == 0
    assert 'reused' in capsys.readouterr().out and calls == ['mint']
    assert client.main(['--session', 'sess-1', 'mint', '--new']) == 0
    assert calls == ['mint', 'mint'] and path.read_text() != token


def test_a_token_near_its_end_is_replaced(runtime, monkeypatch, redis):
    calls = _fake_service(monkeypatch, redis)
    client.write_private(client.token_path('sess-1'), _token_expiring_in(5 * 60))
    client.mint('sess-1')
    assert calls == ['mint']


def _token_expiring_in(seconds):
    import jwt

    now = int(time.time())
    return jwt.encode({'id': AGENT_USER_ID, 'iat': now, 'exp': now + seconds}, 'x' * 40, algorithm='HS256')


def test_sweep_removes_only_ended_sessions(runtime):
    client.write_private(client.token_path('live'), _token_expiring_in(600))
    client.write_private(client.token_path('ended'), _token_expiring_in(-1))
    client.write_private(client.token_path('junk'), 'not a token')
    assert sorted(client.sweep()) == ['ended', 'junk']
    assert client.token_path('live').exists()


def test_revoke_removes_the_file_even_when_the_service_is_down(runtime, monkeypatch, redis, capsys):
    _fake_service(monkeypatch, redis)
    client.mint('sess-1')
    assert client.main(['--session', 'sess-1', 'revoke']) == 0
    assert 'revoked 1 token' in capsys.readouterr().out
    assert not client.session_dir('sess-1').exists()

    client.write_private(client.token_path('sess-2'), 'x')
    monkeypatch.setenv('LLLM_AGENT_TOKEN_SOCKET', str(runtime / 'nothing.sock'))
    monkeypatch.setattr(client, 'ask_service', REAL_ASK_SERVICE)
    assert client.main(['--session', 'sess-2', 'revoke']) == 1
    assert 'does not answer' in capsys.readouterr().err
    assert not client.session_dir('sess-2').exists()


def test_commands_need_a_well_formed_session(runtime, monkeypatch, capsys):
    monkeypatch.delenv('LLLM_AGENT_SESSION', raising=False)
    assert client.main(['mint']) == 1
    assert client.main(['--session', '../x', 'path']) == 1
    monkeypatch.setenv('LLLM_AGENT_SESSION', 'sess-9')
    assert client.main(['path']) == 0
    assert capsys.readouterr().out.strip() == str(client.token_path('sess-9'))


@pytest.mark.parametrize(
    ('command', 'blocked'),
    [
        ('scripts/agent-account/agent-token mint', True),
        ('agent-token --session x revoke', True),
        ('agent-token backend up', True),
        ('systemctl --user stop lllm-backend', True),
        ('systemctl --user --no-block restart lllm-backend.service', True),
        ('make backend', True),
        ('make -C ~/local-llm backend', True),
        ('agent-token path', False),
        ('agent-token status', False),
        ('curl -H "Authorization: Bearer $(cat "$(agent-token path)")" localhost:4000/api/v1/auths/', False),
        ('make test-backend', False),
        ('systemctl --user status lllm-backend', False),
        # What the first version's pattern let through.
        ('scripts/agent-account/agent-token --session=x mint', True),
        ('"agent-token" mint', True),
        ('systemctl start --user lllm-backend', True),
        ('systemctl --user stop lllm-agent-tokens', True),
        ('gmake backend', True),
        ('cd ~/local-llm && bash -c "agent-token backend down"', True),
        # Words inside a quoted argument are not a command.
        ('grep -n "make backend" Makefile', False),
        ('git commit -m "agent-token mint: docs"', False),
        ('echo "unbalanced', False),
        # Found in the second review.
        ('[ $# -gt 0 ] && agent-token mint', True),
        ('echo x#y; agent-token mint', True),
        ('curl http://127.0.0.1:4000/#/a && make backend', True),
        ('bash -lc "agent-token revoke"', True),
        ('sh -ec "systemctl --user stop lllm-backend"', True),
        ('echo \'{"session_id": "main"}\' | agent-token hook session-end', True),
        ('agent-token path\necho mint', False),
        ('agent-token status\nmake backend', True),
        ("cat > notes.md <<'EOF'\nrun agent-token mint, then make backend\nEOF\nwc -l notes.md", False),
        ('git commit -F - <<EOF\nfix: agent-token mint docs\nEOF\nagent-token mint', True),
        # Found in the third review: `-c` of a command that is not a shell is no script.
        ("grep -c 'make backend' AGENTS.md", False),
        ("grep -rnc 'agent-token mint' docs", False),
        ("rg -c 'systemctl --user stop lllm-backend' .", False),
        ('env bash -c "agent-token mint"', True),
        ('docker exec box sh -c "make backend"', True),
        # A trailing comment is no command; the next line is.
        ('curl -s http://127.0.0.1:4000/health  # needs make backend running', False),
        ('ls  # make backend\nagent-token mint', True),
        # A quoted `#` is no comment.
        ("git commit -m '#123 fix' && make backend", True),
        ("grep '#' f; make backend", True),
        ('git log --grep "#1216" && agent-token mint', True),
        ('echo "it\'s" # make backend', False),
        ('echo "a \\" # b" && make backend', True),
        ("su -c 'make backend'", True),
        # A here-string, a shift or a quoted `<<` hides nothing.
        ('read a b <<< hi\nagent-token mint', True),
        ('echo "a << b"\nagent-token mint', True),
        ('echo $((1<<x))\nagent-token mint', True),
        ("bash -c 'cat <<EOF\nx\nEOF'\nagent-token mint", True),
        # Other heredoc delimiters and an indented `<<-` terminator.
        ("cat <<'END-OF-DOC'\nIt's agent-token mint here\nEND-OF-DOC", False),
        ('cat <<\\EOF\nmake backend\nEOF', False),
        ('cat <<-EOF\n\tmake backend\n\tEOF\nwc -l x', False),
        ('cat <<EOF\nmake backend\n  EOF\nEOF', False),
    ],
)
def test_subagents_may_not_mint_revoke_or_drive_the_backend(command, blocked, capsys):
    event = {'tool_name': 'Bash', 'tool_input': {'command': command}}
    assert client.hook_pre_tool_use({**event, 'agent_id': 'sub-1'}) == (2 if blocked else 0)
    assert client.hook_pre_tool_use(event) == 0
    assert client.hook_pre_tool_use({'agent_id': 'sub-1', 'tool_name': 'Read'}) == 0


def test_the_session_start_hook_exports_the_session(runtime, monkeypatch):
    env_file = runtime / 'env'
    monkeypatch.setenv('CLAUDE_ENV_FILE', str(env_file))
    client.hook_session_start({'session_id': 'abc-123'})
    client.hook_session_start({'session_id': 'bad id; rm -rf ~'})
    assert env_file.read_text() == 'export LLLM_AGENT_SESSION=abc-123\n'


def test_hooks_read_their_event_from_stdin(runtime, monkeypatch):
    monkeypatch.setenv('CLAUDE_ENV_FILE', str(runtime / 'env'))
    monkeypatch.setattr('sys.stdin', io.StringIO(json.dumps({'session_id': 's-1'})))
    assert client.main(['hook', 'session-start']) == 0
    monkeypatch.setattr('sys.stdin', io.StringIO('not json'))
    assert client.main(['hook', 'pre-tool-use']) == 0


def test_backend_is_started_once_and_stopped_only_by_its_starter(runtime, monkeypatch):
    ran = []
    up = SimpleNamespace(value=True)
    monkeypatch.setattr(client, 'backend_up', lambda timeout=2.0: up.value)

    def run(command, check):
        ran.append(command)
        up.value = command[2] == 'start'
        return subprocess.CompletedProcess(command, 0)

    monkeypatch.setattr(client.subprocess, 'run', run)
    monkeypatch.setattr(client, 'unit_state', lambda: 'active' if up.value else 'inactive')

    assert 'already up' in client.start_backend('sess-1')
    assert ran == [] and not client.backend_marker().exists()
    assert 'not started by this session' in client.stop_backend('sess-1')

    up.value = False
    assert 'started' in client.start_backend('sess-1')
    assert ran == [['systemctl', '--user', 'start', 'lllm-backend']]
    assert 'not started by this session' in client.stop_backend('sess-2')
    assert 'started by session sess-1' in client.status(None)
    assert client.stop_backend('sess-1') == 'backend: stopped (lllm-backend)'
    assert ran[-1] == ['systemctl', '--user', 'stop', 'lllm-backend']
    assert not client.backend_marker().exists()


def test_the_session_end_hook_revokes_and_stops_what_the_session_started(runtime, monkeypatch, redis):
    calls = _fake_service(monkeypatch, redis)
    ran = []
    monkeypatch.setattr(client.subprocess, 'run', lambda command, check: ran.append(command))
    client.mint('sess-1')
    client.write_private(client.backend_marker(), 'sess-1')
    client.hook_session_end({'session_id': 'sess-1'})
    assert calls == ['mint', 'revoke'] and not client.session_dir('sess-1').exists()
    assert ran == [['systemctl', '--user', 'stop', 'lllm-backend', '--no-block']]
    client.hook_session_end({'session_id': 'sess-2'})
    assert calls == ['mint', 'revoke']


def test_status_reports_the_token_and_the_backend(runtime, monkeypatch, redis):
    _fake_service(monkeypatch, redis)
    monkeypatch.setattr(client, 'backend_up', lambda timeout=2.0: False)
    assert 'none valid' in client.status('sess-1')
    client.mint('sess-1')
    report = client.status('sess-1')
    assert 'valid until' in report and 'backend: down' in report


def test_a_session_booting_the_backend_keeps_it_from_another(runtime, monkeypatch):
    """Session A started the unit and it is still booting: B waits for it and claims nothing."""
    ran = []
    answers = iter([False, False, True])
    monkeypatch.setattr(client, 'backend_up', lambda timeout=2.0: next(answers))
    monkeypatch.setattr(client, 'unit_state', lambda: 'activating')
    monkeypatch.setattr(client.time, 'sleep', lambda _s: None)
    monkeypatch.setattr(client.subprocess, 'run', lambda command, check: ran.append(command))
    client.write_private(client.backend_marker(), 'sess-a')

    assert 'started by another session' in client.start_backend('sess-b')
    assert ran == [] and client.backend_marker().read_text() == 'sess-a'


def test_a_unit_that_never_answers_is_reported(runtime, monkeypatch):
    monkeypatch.setattr(client, 'backend_up', lambda timeout=2.0: False)
    monkeypatch.setattr(client, 'unit_state', lambda: 'activating')
    with pytest.raises(client.AgentTokenError, match='starting but not answering'):
        client.start_backend('sess-b', wait=0)
    ran = []
    monkeypatch.setattr(client, 'unit_state', lambda: 'inactive')
    monkeypatch.setattr(client.subprocess, 'run', lambda command, check: ran.append(command))
    with pytest.raises(client.AgentTokenError, match='started but not answering'):
        client.start_backend('sess-b', wait=0)
    assert ran == [['systemctl', '--user', 'start', 'lllm-backend']]


def test_unit_state_reads_systemctl(monkeypatch):
    def run(command, check, capture_output, text, timeout):
        assert command == ['systemctl', '--user', 'is-active', 'lllm-backend'] and check is False
        return subprocess.CompletedProcess(command, 3, stdout='activating\n')

    monkeypatch.setattr(client.subprocess, 'run', run)
    assert client.unit_state() == 'activating'

    def missing(*_a, **_k):
        raise FileNotFoundError('systemctl')

    monkeypatch.setattr(client.subprocess, 'run', missing)
    assert client.unit_state() == ''


@pytest.mark.parametrize('reason', ['clear', 'resume'])
def test_clear_or_resume_hands_the_backend_to_the_next_session(runtime, monkeypatch, redis, reason):
    """No stop and start again: the window goes on as a new session, which takes the backend over."""
    _fake_service(monkeypatch, redis)
    ran = []
    monkeypatch.setattr(client.subprocess, 'run', lambda command, check: ran.append(command))
    monkeypatch.setenv('CLAUDE_ENV_FILE', str(runtime / 'env'))
    client.mint('sess-1')
    client.write_private(client.backend_marker(), 'sess-1')

    client.hook_session_end({'session_id': 'sess-1', 'reason': reason})
    assert ran == [] and client.backend_marker().read_text() == client.HANDOFF
    assert not client.session_dir('sess-1').exists()

    client.hook_session_start({'session_id': 'sess-2', 'source': reason})
    assert client.backend_marker().read_text() == 'sess-2'
    client.hook_session_end({'session_id': 'sess-2', 'reason': 'prompt_input_exit'})
    assert ran == [['systemctl', '--user', 'stop', 'lllm-backend', '--no-block']]


def test_a_handoff_nobody_took_is_claimed_by_backend_up(runtime, monkeypatch):
    monkeypatch.setattr(client, 'backend_up', lambda timeout=2.0: True)
    monkeypatch.setattr(client, 'unit_state', lambda: 'active')
    client.write_private(client.backend_marker(), client.HANDOFF)
    assert 'taken over' in client.start_backend('sess-3')
    assert client.backend_marker().read_text() == 'sess-3'


def test_a_fresh_session_does_not_take_a_handoff(runtime, monkeypatch):
    monkeypatch.setenv('CLAUDE_ENV_FILE', str(runtime / 'env'))
    client.write_private(client.backend_marker(), client.HANDOFF)
    client.hook_session_start({'session_id': 'sess-9', 'source': 'startup'})
    assert client.backend_marker().read_text() == client.HANDOFF


def test_private_files_never_change_the_runtime_dirs_own_mode(runtime):
    os.chmod(runtime, 0o755)
    client.write_private(client.backend_marker(), 'sess-1')
    client.write_private(client.token_path('sess-1'), 'x')
    assert stat.S_IMODE(runtime.stat().st_mode) == 0o755
    for directory in (client.runtime_dir(), client.session_dir('sess-1')):
        assert stat.S_IMODE(directory.stat().st_mode) == 0o700


def test_a_peer_that_sends_nothing_is_answered_and_let_go(runtime, service, monkeypatch):
    monkeypatch.setattr(agent_tokens, 'READ_TIMEOUT_SECONDS', 0.1)
    path = agent_tokens.socket_path()

    def stay_silent():
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(5)
            sock.connect(str(path))
            return json.loads(sock.makefile().readline())

    assert _with_server(service, path, stay_silent) == {'ok': False, 'error': 'send one JSON object per line'}


def test_service_and_client_honour_the_same_socket_override(runtime, monkeypatch):
    monkeypatch.setenv('LLLM_AGENT_TOKEN_SOCKET', str(runtime / 'other.sock'))
    assert agent_tokens.socket_path() == client.socket_path() == runtime / 'other.sock'


def test_a_handoff_is_taken_without_an_env_file(runtime, monkeypatch):
    monkeypatch.delenv('CLAUDE_ENV_FILE', raising=False)
    client.write_private(client.backend_marker(), client.HANDOFF)
    client.hook_session_start({'session_id': 'sess-4', 'source': 'clear'})
    assert client.backend_marker().read_text() == 'sess-4'


def test_backend_up_waits_out_a_stop_in_progress(runtime, monkeypatch):
    """A session's `--no-block` stop is still tearing down: start afresh once it is done, not use the dying one."""
    states = iter(['deactivating', 'deactivating', 'inactive', 'inactive'])
    up = SimpleNamespace(value=False)
    ran = []
    monkeypatch.setattr(client, 'unit_state', lambda: next(states))
    monkeypatch.setattr(client.time, 'sleep', lambda _s: None)
    monkeypatch.setattr(client, 'backend_up', lambda timeout=2.0: up.value)

    def run(command, check):
        ran.append(command)
        up.value = True

    monkeypatch.setattr(client.subprocess, 'run', run)
    assert 'started' in client.start_backend('sess-5')
    assert ran == [['systemctl', '--user', 'start', 'lllm-backend']]
    assert client.backend_marker().read_text() == 'sess-5'


def test_unit_state_gives_up_on_a_hung_systemctl(monkeypatch):
    def hang(command, check, capture_output, text, timeout):
        raise subprocess.TimeoutExpired(command, timeout)

    monkeypatch.setattr(client.subprocess, 'run', hang)
    assert client.unit_state() == ''


def test_a_handoff_that_never_answers_is_reported_once(runtime, monkeypatch):
    waits = []
    monkeypatch.setattr(client, 'unit_state', lambda: 'activating')
    monkeypatch.setattr(client, '_wait_for_backend', lambda wait: waits.append(wait) or False)
    client.write_private(client.backend_marker(), client.HANDOFF)
    with pytest.raises(client.AgentTokenError, match='handed over but is not answering'):
        client.start_backend('sess-6', wait=5)
    assert waits == [5]


def test_session_end_stops_the_backend_before_revoking(runtime, monkeypatch, redis):
    order = []
    _fake_service(monkeypatch, redis)
    client.mint('sess-7')
    client.write_private(client.backend_marker(), 'sess-7')
    monkeypatch.setattr(client.subprocess, 'run', lambda command, check: order.append('stop'))
    real_revoke = client.revoke
    monkeypatch.setattr(client, 'revoke', lambda session: order.append('revoke') or real_revoke(session))
    client.hook_session_end({'session_id': 'sess-7', 'reason': 'other'})
    assert order == ['stop', 'revoke']
