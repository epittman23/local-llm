"""The plan tools (`create_tasks`, `update_task`): the event they send, and the prompt that tells the model to plan."""

import asyncio
import inspect
import json

from local_llm.tools import builtin
from local_llm.utils import middleware
from local_llm.utils.tools import convert_function_to_pydantic_model


class _Chats:
    def __init__(self):
        self.tasks = {}

    async def update_chat_tasks_by_id(self, chat_id, tasks):
        self.tasks[chat_id] = [dict(t) for t in tasks]

    async def get_chat_tasks_by_id(self, chat_id):
        return [dict(t) for t in self.tasks.get(chat_id, [])]


def _emitter(events):
    async def emit(event):
        events.append(event)

    return emit


def test_create_tasks_stores_the_plan_and_sends_it_to_the_page(monkeypatch):
    chats = _Chats()
    monkeypatch.setattr(builtin, 'Chats', chats)
    events = []
    out = asyncio.run(
        builtin.create_tasks(
            [{'content': 'Load the data'}, {'content': ' ', 'status': 'pending'}, {'content': 'Fit', 'status': 'odd'}],
            __chat_id__='c1',
            __event_emitter__=_emitter(events),
        )
    )
    plan = [
        {'id': '1', 'content': 'Load the data', 'status': 'pending'},
        {'id': '3', 'content': 'Fit', 'status': 'pending'},
    ]
    assert chats.tasks['c1'] == plan
    assert events == [{'type': 'chat:message:tasks', 'data': {'tasks': plan}}]
    assert json.loads(out)['summary']['total'] == 2


def test_update_task_marks_one_step_and_sends_the_whole_list(monkeypatch):
    chats = _Chats()
    chats.tasks['c1'] = [
        {'id': 'a', 'content': 'A', 'status': 'pending'},
        {'id': 'b', 'content': 'B', 'status': 'pending'},
    ]
    monkeypatch.setattr(builtin, 'Chats', chats)
    events = []
    asyncio.run(builtin.update_task('b', 'in_progress', __chat_id__='c1', __event_emitter__=_emitter(events)))
    assert [t['status'] for t in chats.tasks['c1']] == ['pending', 'in_progress']
    assert events[-1]['data']['tasks'][1]['status'] == 'in_progress'
    missing = json.loads(asyncio.run(builtin.update_task('zz', __chat_id__='c1', __event_emitter__=_emitter(events))))
    assert 'not found' in missing['error']


def test_the_plan_tools_need_a_saved_chat(monkeypatch):
    monkeypatch.setattr(builtin, 'Chats', _Chats())
    out = asyncio.run(builtin.create_tasks([{'content': 'x'}], __chat_id__='local:abc'))
    assert 'error' in json.loads(out)


def test_the_tool_descriptions_say_when_and_how_to_plan():
    create = convert_function_to_pydantic_model(builtin.create_tasks).__doc__ or ''
    update = convert_function_to_pydantic_model(builtin.update_task).__doc__ or ''
    assert 'three or more steps' in create
    assert 'update_task' in create
    assert 'replace the whole plan' in create
    assert 'in_progress when you start it' in update


def _add_tools(monkeypatch, offered):
    async def get_builtin_tools(*args, **kwargs):
        return {name: {'spec': {'name': name}} for name in offered}

    async def add_file_context(messages, chat_id, user):
        return messages

    monkeypatch.setattr(middleware, 'get_builtin_tools', get_builtin_tools)
    monkeypatch.setattr(middleware, 'add_file_context', add_file_context)
    form = {'messages': [{'role': 'system', 'content': 'sys'}, {'role': 'user', 'content': 'hi'}]}
    tools = {}
    model = {'info': {'meta': {'builtinTools': {'knowledge': False}}}}
    asyncio.run(middleware._add_builtin_tools(None, form, None, model, {}, {}, None, [], {}, False, tools))
    return form, tools


def test_the_planning_prompt_comes_with_the_plan_tools(monkeypatch):
    form, tools = _add_tools(monkeypatch, ['create_tasks', 'update_task'])
    assert set(tools) == {'create_tasks', 'update_task'}
    system = form['messages'][0]['content']
    assert system.startswith('sys')
    assert system.endswith(middleware.TASK_LIST_PROMPT)
    assert 'create_tasks' in middleware.TASK_LIST_PROMPT and 'update_task' in middleware.TASK_LIST_PROMPT


def test_no_planning_prompt_without_the_plan_tools(monkeypatch):
    form, _ = _add_tools(monkeypatch, ['search_web'])
    assert middleware.TASK_LIST_PROMPT not in form['messages'][0]['content']


def test_bash_requires_a_one_sentence_description_in_its_schema_only():
    from types import SimpleNamespace

    from local_llm.utils import tools

    ctx = tools._BuiltinToolContext(SimpleNamespace(), {}, {}, {}, False, {})
    params = tools._builtin_tool_spec(builtin.bash, ctx)['parameters']
    assert params['required'] == ['command', 'description']
    assert 'One short sentence' in params['properties']['description']['description']
    # The function itself does not: a call that leaves it out still runs its command.
    assert inspect.signature(builtin.bash).parameters['description'].default is None
    # Another tool's schema is untouched.
    assert 'description' not in tools._builtin_tool_spec(builtin.view, ctx)['parameters'].get('required', [])
