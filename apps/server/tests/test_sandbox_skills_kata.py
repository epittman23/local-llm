"""Skill files in a real sandbox (docs/plans/skills.md, Phase 4): the Kata backend through SandboxManager and `bash`.

Skipped unless LLLM_TEST_KATA=1 (owner decision Q3), like
test_sandbox_uploads_kata.py, whose needs it shares (Docker with `kata-clh`,
both sandbox images, udisks2 and an active local login session) and whose
fixtures it uses through test_sandbox_kata.py. Pins that, with a skill
offered and synced into /workspace/skills:

- it is a read-only mount (`ro` in /proc/mounts) beside the uploads mount,
  holding SKILL.md and the skill's nested files, mode 0444, folders 0755;
- as UID 1000, a script in it runs (`python /workspace/skills/<id>/...`)
  and writes its output to the rest of /workspace, which works;
- as UID 1000, writing, deleting, renaming, `chmod`, creating a file or a
  folder in it and moving or removing the mount itself all fail, and the
  files are unchanged;
- an unchanged set is not put again; a changed skill shows its new files,
  and one no longer offered goes.

Run from apps/server (any LLLM_SECRET_KEY of 32 characters or more):

    LLLM_TEST_KATA=1 LLLM_SECRET_KEY=... uv run --frozen python -m pytest tests/test_sandbox_skills_kata.py -v -s
"""

import asyncio
import hashlib
import json
import os
from types import SimpleNamespace

import pytest

if os.environ.get('LLLM_TEST_KATA') != '1':
    pytest.skip('set LLLM_TEST_KATA=1 on a host with Docker and Kata (kata-clh) to run these', allow_module_level=True)

import test_sandbox_kata as kata_tests

from local_llm.models.chats import Chats
from local_llm.models.skills import SkillFileModel, SkillFiles, Skills
from local_llm.models.users import Users
from local_llm.sandbox.kata import KataDockerBackend
from local_llm.sandbox.manager import SandboxManager, SandboxSettings
from local_llm.sandbox.workspaces import MemoryWorkspaces
from local_llm.tools import builtin

USER = SimpleNamespace(id='owner', role='user')

# test_sandbox_kata.py's fixtures, taken by name: its Docker client, sandbox network, keys and backend.
client = kata_tests.client
network = kata_tests.network
keys = kata_tests.keys
backend = kata_tests.backend
Keys = kata_tests.Keys

SCRIPT = b"""import sys
from pathlib import Path

rows = [line.split(',') for line in Path(sys.argv[1]).read_text().splitlines()]
total = sum(int(row[1]) for row in rows[1:])
Path('/workspace/work').mkdir(exist_ok=True)
Path('/workspace/work/total.txt').write_text(f'{total}\\n')
print(f'total {total}')
"""


class _Chats:
    def __init__(self, chat_id: str) -> None:
        self.chat_id = chat_id

    async def usable(self, chat_id, user):
        return chat_id == self.chat_id and user.id == USER.id

    async def updated_at(self, chat_ids):
        return {}


async def _settings() -> SandboxSettings:
    return SandboxSettings()


@pytest.fixture
def library(monkeypatch):
    """Skills by id, as the skills tables would give them to the owner; returns the function that adds one."""
    skills: dict[str, SimpleNamespace] = {}
    files: dict[str, dict[str, bytes]] = {}

    def add(skill_id: str, content: str, skill_files: dict[str, bytes], updated_at: int = 1) -> None:
        skills[skill_id] = SimpleNamespace(
            id=skill_id, name=skill_id, content=content, updated_at=updated_at, is_active=True
        )
        files[skill_id] = dict(skill_files)

    async def get_skills(user_id=None, ids=None, db=None):
        return [skills[i] for i in ids or [] if i in skills and user_id == USER.id]

    async def list_files_by_skill_ids(skill_ids, db=None):
        return {
            i: [
                SkillFileModel(path=p, size=len(d), sha256=hashlib.sha256(d).hexdigest(), updated_at=1)
                for p, d in sorted(files[i].items())
            ]
            for i in skill_ids
            if files.get(i)
        }

    async def get_files_with_data(skill_id, db=None):
        return sorted(files[skill_id].items())

    async def get_user_by_id(user_id, db=None):
        return USER if user_id == USER.id else None

    async def is_chat_owner(chat_id, user_id, db=None):
        return user_id == USER.id

    monkeypatch.setattr(Skills, 'get_skills', get_skills)
    monkeypatch.setattr(SkillFiles, 'list_files_by_skill_ids', list_files_by_skill_ids)
    monkeypatch.setattr(SkillFiles, 'get_files_with_data', get_files_with_data)
    monkeypatch.setattr(Users, 'get_user_by_id', get_user_by_id)
    monkeypatch.setattr(Chats, 'is_chat_owner', is_chat_owner)
    return add


def test_skills_are_a_read_only_mount_whose_scripts_run_and_write_to_the_rest_of_the_workspace(
    backend: KataDockerBackend, keys: Keys, library, monkeypatch
) -> None:
    chat = keys.new(backend)
    manager = SandboxManager(backend, workspaces=MemoryWorkspaces(), chats=_Chats(chat), settings=_settings)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(sandbox=manager)))
    library('sums', '# Sums\nRun scripts/total.py on a CSV.\n', {'scripts/total.py': SCRIPT, 'data/x.csv': b'k,v\n'})
    library('other', '# Other\n', {})
    puts: list[list[str]] = []
    real_put = backend.put_skills

    async def counted(chat_id, skill_list):
        puts.append([name for name, _ in skill_list])
        await real_put(chat_id, skill_list)

    monkeypatch.setattr(backend, 'put_skills', counted)

    async def bash(command: str, *skill_ids: str) -> dict:
        out = await builtin.bash(
            command=command,
            __request__=request,
            __user__={'id': USER.id},
            __chat_id__=chat,
            __metadata__={'skill_ids': list(skill_ids)},
        )
        return json.loads(out)

    async def go() -> None:
        first = await bash(
            'cat skills/sums/SKILL.md && stat -c "%a %n" skills/sums skills/sums/scripts skills/sums/scripts/total.py'
            ' && grep " /workspace/skills " /proc/mounts && grep -c " /workspace/uploads " /proc/mounts',
            'sums',
        )
        assert first['returncode'] == 0, first
        lines = first['stdout'].splitlines()
        assert lines[:2] == ['# Sums', 'Run scripts/total.py on a CSV.'], first
        assert [line.split()[0] for line in lines[2:5]] == ['755', '755', '444'], first
        mount = lines[5]
        assert 'ro' in mount.split()[3].split(','), mount
        assert lines[6] == '1', 'the uploads mount is still there beside it'
        print('\nsynced:', lines[2:5], '| mount:', mount)

        # A script runs from the read-only mount as UID 1000 and writes to the rest of /workspace.
        ran = await bash(
            'printf "k,v\\na,2\\nb,3\\n" > in.csv && id -u && python /workspace/skills/sums/scripts/total.py in.csv'
            ' && cat work/total.txt',
            'sums',
        )
        assert ran['returncode'] == 0, ran
        assert ran['stdout'] == '1000\ntotal 5\n5\n', ran

        attempts = {
            'write': 'echo x > skills/sums/SKILL.md',
            'append': 'echo x >> skills/sums/scripts/total.py',
            'delete': 'rm -f skills/sums/SKILL.md',
            'chmod': 'chmod 666 skills/sums/SKILL.md',
            'chmod a folder': 'chmod 777 skills/sums/scripts',
            'rename inside': 'mv skills/sums/SKILL.md skills/sums/x.md',
            'create beside': 'touch skills/sums/new',
            'make a folder': 'mkdir skills/mine',
            'remove a skill': 'rm -rf skills/sums',
            'move the mount aside': 'mv /workspace/skills /workspace/x',
            'remove the mount': 'rmdir /workspace/skills',
            'move a file out': 'mv skills/sums/SKILL.md moved.md',
        }
        for what, command in attempts.items():
            result = await bash(command, 'sums')
            assert result['returncode'] != 0, (what, result)
            print(f'{what}: exit {result["returncode"]}: {result["stderr"].strip()}')
        after = await bash('cat skills/sums/SKILL.md && ls -A skills skills/sums', 'sums')
        assert after['stdout'] == (
            '# Sums\nRun scripts/total.py on a CSV.\nskills:\nsums\n\nskills/sums:\nSKILL.md\ndata\nscripts\n'
        ), after
        assert puts == [['sums']], 'an unchanged set is put once'

        # A changed skill shows its new files; one no longer offered goes.
        library('sums', '# Sums v2\n', {'scripts/total.py': SCRIPT}, updated_at=2)
        changed = await bash('cat skills/sums/SKILL.md && ls -A skills/sums skills', 'sums', 'other')
        assert changed['stdout'] == '# Sums v2\nskills:\nother\nsums\n\nskills/sums:\nSKILL.md\nscripts\n', changed
        removed = await bash('ls -A skills', 'other')
        assert removed['stdout'] == 'other\n', removed
        assert puts == [['sums'], ['sums', 'other'], ['other']]

        await manager.release(chat)

    asyncio.run(go())
