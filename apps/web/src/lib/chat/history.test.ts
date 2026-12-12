// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
	addResponses,
	addUserMessage,
	applyChatEvent,
	canContinue,
	cutOffReason,
	editContent,
	emptyHistory,
	finishReplies,
	type History,
	hasPendingAssistantLeaf,
	isGenerating,
	messagesList,
	normalizeHistory,
	pendingAskUser,
	replyColumns,
	saveReplyAsCopy,
	showBranch,
	siblingsOf,
	stopReplies,
	toApiMessages,
	updateMessage
} from './history';
import { getOutputText } from './structuredOutput';

function conversation() {
	let h = emptyHistory();
	const u = addUserMessage(h, null, { content: 'hi', models: ['m1'] });
	const r = addResponses(u.history, u.id, [{ id: 'm1', name: 'Model 1' }]);
	h = r.history;
	return { h, userId: u.id, replyId: r.targets[0].message_id };
}

describe('building a conversation', () => {
	it('links user and reply and makes the reply current', () => {
		const { h, userId, replyId } = conversation();
		expect(h.currentId).toBe(replyId);
		expect(h.messages[userId].childrenIds).toEqual([replyId]);
		expect(messagesList(h, replyId).map((m) => m.role)).toEqual(['user', 'assistant']);
		expect(isGenerating(h)).toBe(true);
	});
	it('never mutates the history it was given', () => {
		const { h, userId } = conversation();
		const before = JSON.stringify(h);
		addResponses(h, userId, [{ id: 'm2' }]);
		updateMessage(h, userId, { content: 'x' });
		expect(JSON.stringify(h)).toBe(before);
	});
	it('fans out to several models with their column index', () => {
		const u = addUserMessage(emptyHistory(), null, { content: 'q' });
		const { targets } = addResponses(u.history, u.id, [{ id: 'a' }, { id: 'a' }]);
		expect(targets.map((t) => [t.model_id, t.modelIdx])).toEqual([
			['a', 0],
			['a', 1]
		]);
	});
	it('navigates siblings to the newest branch below', () => {
		const { h, userId } = conversation();
		const again = addResponses(h, userId, [{ id: 'm1' }]).history;
		const first = again.messages[userId].childrenIds[0];
		expect(siblingsOf(again, again.messages[first])).toHaveLength(2);
		expect(showBranch(again, first).currentId).toBe(first);
		expect(showBranch(again, userId).currentId).toBe(again.messages[userId].childrenIds[1]);
	});
});

describe('streaming events', () => {
	const ev = (message_id: string, type: string, data: unknown) => ({ chat_id: 'c', message_id, data: { type, data } });

	it('appends OpenAI deltas, skips a leading newline, and finishes', () => {
		let { h, replyId } = conversation();
		h = applyChatEvent(h, ev(replyId, 'chat:completion', { choices: [{ delta: { content: '\n' } }] })).history;
		h = applyChatEvent(h, ev(replyId, 'chat:completion', { choices: [{ delta: { content: 'Hel' } }] })).history;
		h = applyChatEvent(h, ev(replyId, 'chat:completion', { choices: [{ delta: { content: 'lo' } }] })).history;
		const end = applyChatEvent(h, ev(replyId, 'chat:completion', { done: true, usage: { total_tokens: 3 } }));
		expect(end.history.messages[replyId]).toMatchObject({ content: 'Hello', done: true, usage: { total_tokens: 3 } });
		expect(end.effects).toEqual([{ kind: 'done', messageId: replyId, content: 'Hello' }]);
	});
	it('turns a task-list event into a plan effect and leaves the history alone', () => {
		const { h, replyId } = conversation();
		const tasks = [
			{ id: '1', content: 'Read the data', status: 'completed' },
			{ id: '2', content: 'Fit the model', status: 'in_progress' }
		];
		const r = applyChatEvent(h, ev(replyId, 'chat:message:tasks', { tasks }));
		expect(r.history).toBe(h);
		expect(r.effects).toEqual([{ kind: 'plan', plan: tasks }]);
		// The plan is the chat's: an event naming a message this history lacks still applies.
		expect(applyChatEvent(h, ev('elsewhere', 'chat:message:tasks', { tasks: [] })).effects).toEqual([
			{ kind: 'plan', plan: [] }
		]);
	});
	it("turns a sub-agent event into a subagents effect, though it names none of the chat's messages", () => {
		const { h } = conversation();
		const reading = { used: 1200, window: 8192, threshold: null, breakdown: { system: 200, messages: 1000 } };
		const r = applyChatEvent(h, {
			chat_id: 'c',
			message_id: null as unknown as string,
			data: { type: 'chat:subagents', data: { id: 'sub1', state: 'running', context: reading } }
		});
		expect(r.history).toBe(h);
		expect(r.effects).toEqual([
			{
				kind: 'subagents',
				change: {
					id: 'sub1',
					state: 'running',
					context: {
						used: 1200,
						estimated: undefined,
						measured: false,
						window: 8192,
						threshold: null,
						breakdown: reading.breakdown
					}
				}
			}
		]);
		// A state alone, or a reading alone; an unknown state is left out, and an event naming no sub-agent does nothing.
		expect(applyChatEvent(h, ev('', 'chat:subagents', { id: 'sub1', state: 'done' })).effects).toEqual([
			{ kind: 'subagents', change: { id: 'sub1', state: 'done' } }
		]);
		expect(applyChatEvent(h, ev('', 'chat:subagents', { id: 'sub1', state: 'paused' })).effects).toEqual([
			{ kind: 'subagents', change: { id: 'sub1' } }
		]);
		expect(applyChatEvent(h, ev('', 'chat:subagents', { state: 'done' })).effects).toEqual([]);
	});
	it('takes structured output as the content', () => {
		const { h, replyId } = conversation();
		const out = applyChatEvent(
			h,
			ev(replyId, 'chat:completion', {
				output: [{ type: 'message', content: [{ type: 'output_text', text: 'From output' }] }]
			})
		).history;
		expect(out.messages[replyId].content).toBe('From output');
	});
	it('marks an error on the reply and reports it', () => {
		const { h, replyId } = conversation();
		const r = applyChatEvent(h, ev(replyId, 'chat:completion', { error: { detail: 'Model not found' } }));
		expect(r.history.messages[replyId].done).toBe(true);
		expect(String(r.history.messages[replyId].error?.content)).toContain('Model not found');
		expect(r.effects).toContainEqual({ kind: 'error', text: 'Model not found' });
	});
	it('collects status, sources, code executions, follow-ups and title', () => {
		let { h, replyId } = conversation();
		h = applyChatEvent(h, ev(replyId, 'status', { description: 'Searching' })).history;
		h = applyChatEvent(h, ev(replyId, 'source', { source: { name: 'doc' } })).history;
		h = applyChatEvent(h, ev(replyId, 'source', { type: 'code_execution', id: 'x', code: '1' })).history;
		h = applyChatEvent(h, ev(replyId, 'source', { type: 'code_execution', id: 'x', code: '2' })).history;
		h = applyChatEvent(h, ev(replyId, 'chat:message:follow_ups', { follow_ups: ['more?'] })).history;
		const m = h.messages[replyId];
		expect([m.statusHistory?.length, m.sources?.length, m.code_executions, m.followUps]).toEqual([
			1,
			1,
			[{ type: 'code_execution', id: 'x', code: '2' }],
			['more?']
		]);
		expect(applyChatEvent(h, ev(replyId, 'chat:title', 'Greeting')).effects).toEqual([
			{ kind: 'title', title: 'Greeting' }
		]);
	});
	it('merges a files event into the reply: same id replaced in place, new ones appended', () => {
		let { h, replyId } = conversation();
		const plot = { type: 'file', id: 'f1', name: 'plot.png' };
		h = applyChatEvent(h, ev(replyId, 'files', { files: [plot, { type: 'image', url: '/img/a.png' }] })).history;
		// A tool sends only its new files; the earlier ones stay, in order.
		h = applyChatEvent(h, ev(replyId, 'files', { files: [{ type: 'file', id: 'f2', name: 'report.pdf' }] })).history;
		// A whole-list sender repeats what the reply has; nothing is duplicated, and an id's entry is replaced.
		h = applyChatEvent(
			h,
			ev(replyId, 'chat:message:files', {
				files: [
					{ ...plot, size: 9 },
					{ type: 'image', url: '/img/a.png' },
					{ type: 'image', url: '/img/b.png' }
				]
			})
		).history;
		expect(h.messages[replyId].files).toEqual([
			{ ...plot, size: 9 },
			{ type: 'image', url: '/img/a.png' },
			{ type: 'file', id: 'f2', name: 'report.pdf' },
			{ type: 'image', url: '/img/b.png' }
		]);
		// An entry with neither id nor url is matched whole; an event without a list changes nothing.
		const before = h.messages[replyId].files;
		h = applyChatEvent(h, ev(replyId, 'files', { files: [{ type: 'web', name: 'x' }] })).history;
		h = applyChatEvent(h, ev(replyId, 'files', { files: [{ type: 'web', name: 'x' }] })).history;
		h = applyChatEvent(h, ev(replyId, 'files', {})).history;
		expect(h.messages[replyId].files).toEqual([...(before ?? []), { type: 'web', name: 'x' }]);
	});
	it('a files event skips entries that are not objects, and survives such entries already on the reply', () => {
		let { h, replyId } = conversation();
		h = updateMessage(h, replyId, { files: [null, 'x'] as never });
		h = applyChatEvent(
			h,
			ev(replyId, 'files', { files: [null, 5, 'x', { type: 'file', id: 'f1' }, { type: 'file', id: 'f1' }] })
		).history;
		expect(h.messages[replyId].files).toEqual([null, 'x', { type: 'file', id: 'f1' }]);
	});
	it('a files event with an empty list leaves a reply without files', () => {
		const { h, replyId } = conversation();
		expect(applyChatEvent(h, ev(replyId, 'files', { files: [] })).history.messages[replyId].files).toBeUndefined();
	});
	it('ignores events for messages it does not hold', () => {
		const { h } = conversation();
		expect(applyChatEvent(h, ev('nope', 'chat:message:delta', { content: 'x' })).history).toBe(h);
	});
	it('cancelling the current reply finishes every reply to the same prompt', () => {
		const { h, userId } = conversation();
		const two = addResponses(h, userId, [{ id: 'b' }]).history;
		const r = applyChatEvent(two, ev(two.currentId!, 'chat:tasks:cancel', {}));
		expect(two.messages[userId].childrenIds.every((c) => r.history.messages[c].done)).toBe(true);
		expect(r.effects).toContainEqual({ kind: 'cancelled', current: true });
	});
	it('a cancel marks the replies still being written as stopped, and not one that had finished (S3-D4)', () => {
		const { h, userId } = conversation();
		const two = addResponses(h, userId, [{ id: 'b' }]).history;
		const [first, second] = two.messages[userId].childrenIds;
		const finished = updateMessage(two, first, { done: true, content: 'whole' });
		const r = applyChatEvent(finished, ev(second, 'chat:tasks:cancel', {})).history;
		expect(r.messages[first]).toMatchObject({ done: true });
		expect(r.messages[first].stopped).toBeUndefined();
		expect(r.messages[second]).toMatchObject({ done: true, stopped: true });
	});
	it('a completion that says why it ended keeps its finish_reason (S3-D4)', () => {
		const { h, replyId } = conversation();
		const r = applyChatEvent(h, ev(replyId, 'chat:completion', { done: true, finish_reason: 'length' }));
		expect(r.history.messages[replyId]).toMatchObject({ done: true, finish_reason: 'length' });
	});
	it('a cancel for a reply a later send replaced is not the current one (#516)', () => {
		const { h } = conversation();
		const old = h.currentId ?? '';
		const next = addUserMessage(h, old, { content: 'again' });
		const later = addResponses(next.history, next.id, [{ id: 'a' }]).history;
		const r = applyChatEvent(later, ev(old, 'chat:tasks:cancel', {}));
		expect(r.effects).toContainEqual({ kind: 'cancelled', current: false });
		expect(r.history.messages[old].done).toBe(true);
	});
});

describe('loading and sending', () => {
	it('repairs a broken history from the server', () => {
		const h = normalizeHistory({
			messages: {
				a: { role: 'user', content: 'q', childrenIds: ['b', 'gone'] } as any,
				b: { content: 'r', parentId: 'a', model: 'm', done: false } as any,
				junk: null as any
			},
			currentId: 'missing'
		});
		expect(Object.keys(h.messages)).toEqual(['a', 'b']);
		expect(h.messages.a.childrenIds).toEqual(['b']);
		expect(h.messages.b.role).toBe('assistant');
		expect(h.currentId).toBe('b');
	});
	it('with nothing generating, finishes every reply left unfinished, not only the current one (#150)', () => {
		// A multi-model column interrupted mid-stream: the sibling that is not
		// current was saved unfinished, and stays so through normalisation in
		// case its task is still running.
		const h = normalizeHistory({
			messages: {
				q: { id: 'q', parentId: null, role: 'user', content: 'q', childrenIds: ['a', 'b'] },
				a: { id: 'a', parentId: 'q', role: 'assistant', content: 'x', childrenIds: [], done: true },
				b: { id: 'b', parentId: 'q', role: 'assistant', content: 'y', childrenIds: [], done: false }
			},
			currentId: 'a'
		});
		expect(h.messages.b.done).toBe(false);
		const finished = finishReplies(h);
		expect([finished.messages.a.done, finished.messages.b.done]).toEqual([true, true]);
		expect(finished.messages.q.done).toBeUndefined();
		expect(finishReplies(finished)).toBe(finished);
	});
	it('marks non-current replies done and builds from a flat list', () => {
		const h = normalizeHistory(null, [
			{ id: 'a', role: 'user', content: 'q' },
			{ id: 'b', role: 'assistant', content: 'r' }
		]);
		expect(h.messages.b.parentId).toBe('a');
		expect(h.currentId).toBe('b');
	});
	it('sends images as content parts and tool results in place of their blocks', () => {
		const { h, userId, replyId } = conversation();
		const withImage = updateMessage(h, userId, { files: [{ type: 'image', url: 'data:x' }] });
		const done = updateMessage(withImage, replyId, {
			content: 'A<details type="tool_calls" result="42">\n<summary>t</summary>\n</details>',
			done: true
		});
		expect(toApiMessages(messagesList(done, replyId))).toEqual([
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'hi' },
					{ type: 'image_url', image_url: { url: 'data:x' } }
				]
			},
			{ role: 'assistant', content: 'A42' }
		]);
	});
});

describe('replyColumns', () => {
	it('groups replies by model slot and selects the one on the current path', () => {
		const u = addUserMessage(emptyHistory(), null, { content: 'q', models: ['a', 'b'] });
		let { history: h } = addResponses(u.history, u.id, [{ id: 'a' }, { id: 'b' }]);
		const firstA = h.messages[u.id].childrenIds[0];
		h = addResponses(h, u.id, [{ id: 'a' }], 0).history;
		const cols = replyColumns({ ...h, currentId: firstA }, u.id);
		expect(cols.map((c) => [c.modelIdx, c.messageIds.length, c.selected])).toEqual([
			[0, 2, 0],
			[1, 1, 0]
		]);
	});
});

describe('editing a reply that has structured output (#211)', () => {
	// A streamed reply keeps what the model said in `output`, which the API
	// payload, actions and auto-copy prefer over `content`. An edit that
	// changed only `content` showed the correction while the model kept
	// receiving the original text.
	const output = [
		{ type: 'reasoning', id: 'r1', summary: [], content: [{ type: 'reasoning_text', text: 'six sevens' }] },
		{
			type: 'message',
			id: 'msg_1',
			role: 'assistant',
			status: 'completed',
			content: [{ type: 'output_text', text: 'The answer is 41.' }]
		}
	];
	const history = (): History => ({
		currentId: 'a',
		messages: {
			u: { id: 'u', parentId: null, childrenIds: ['a'], role: 'user', content: 'what is 6*7?' },
			a: {
				id: 'a',
				parentId: 'u',
				childrenIds: [],
				role: 'assistant',
				content: 'The answer is 41.',
				output: output as never,
				done: true
			}
		}
	});

	it('an edit reaches the output, and so the next request', () => {
		const edited = editContent(history(), 'a', 'The answer is 42.');
		expect(edited.messages.a.content).toBe('The answer is 42.');
		expect(edited.messages.a.originalContent).toBe('The answer is 41.');
		expect(getOutputText(edited.messages.a.output)).toBe('The answer is 42.');
		expect(JSON.stringify(toApiMessages(messagesList(edited, 'a')))).not.toContain('41');
	});

	it('Save As Copy gives the copy the edited output and leaves the original alone', () => {
		const h = history();
		const copied = saveReplyAsCopy(h, 'a', 'The answer is 42.');
		const copy = copied.messages[copied.currentId as string];
		expect(getOutputText(copy.output)).toBe('The answer is 42.');
		expect(JSON.stringify(toApiMessages(messagesList(copied, copy.id)))).not.toContain('41');
		expect(getOutputText(copied.messages.a.output)).toBe('The answer is 41.');
	});

	it('tool calls and code runs are kept, in order; only the text is replaced', () => {
		const h = history();
		const withTools = [
			{ type: 'reasoning', id: 'r1', content: [{ type: 'reasoning_text', text: 'compute it' }] },
			{ type: 'function_call', id: 'fc1', call_id: 'c1', name: 'calc', arguments: '{"x":6}' },
			{ type: 'function_call_output', id: 'fo1', call_id: 'c1', output: [{ type: 'input_text', text: '41' }] },
			{ type: 'open_webui:code_interpreter', id: 'ci1', code: 'print(6*7)', output: '42' },
			{ type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text: 'The answer is 41.' }] }
		];
		h.messages.a = { ...h.messages.a, output: withTools as never };
		const edited = editContent(h, 'a', 'The answer is 42.').messages.a.output ?? [];
		expect(edited.map((item) => item.type)).toEqual([
			'function_call',
			'function_call_output',
			'open_webui:code_interpreter',
			'message'
		]);
		expect(edited[3].id).toBe('msg_1');
		expect(getOutputText(edited)).toBe('The answer is 42.');
	});

	it('an edit to nothing leaves no empty message for the model', () => {
		const edited = editContent(history(), 'a', '   ');
		expect(edited.messages.a.output).toEqual([]);
		expect(toApiMessages(messagesList(edited, 'a')).filter((m) => m.role === 'assistant')).toEqual([]);
	});

	it('a reply without output is edited as before', () => {
		const h = history();
		h.messages.a = { ...h.messages.a, output: undefined };
		const edited = editContent(h, 'a', 'The answer is 42.');
		expect(edited.messages.a.output).toBeUndefined();
		expect(edited.messages.a.content).toBe('The answer is 42.');
	});
});

describe('hasPendingAssistantLeaf (#214)', () => {
	const reply = (id: string, extra: Record<string, unknown> = {}) => ({
		id,
		parentId: 'q',
		childrenIds: [] as string[],
		role: 'assistant',
		content: '',
		done: false,
		...extra
	});
	const history = (replies: Record<string, unknown>[]) =>
		({
			currentId: 'b',
			messages: {
				q: { id: 'q', parentId: null, childrenIds: replies.map((r) => r.id), role: 'user', content: 'q' },
				...Object.fromEntries(replies.map((r) => [r.id, r]))
			}
		}) as unknown as Parameters<typeof hasPendingAssistantLeaf>[0];

	it('counts a reply that is not done and has nothing after it', () => {
		expect(hasPendingAssistantLeaf(history([reply('a')]))).toBe(true);
		expect(hasPendingAssistantLeaf(history([reply('a', { done: true })]))).toBe(false);
	});
	it('does not count a reply the conversation went on from', () => {
		expect(hasPendingAssistantLeaf(history([reply('a', { childrenIds: ['next'] })]))).toBe(false);
	});
	it('does not count a reply paused for a tool approval or a question', () => {
		const paused = reply('a', {
			output: [{ type: 'function_call', call_id: 'c1', name: 'lookup', status: 'pending' }]
		});
		expect(hasPendingAssistantLeaf(history([paused]))).toBe(false);
		const answered = reply('a', {
			output: [
				{ type: 'function_call', call_id: 'c1', name: 'lookup', status: 'pending' },
				{ type: 'function_call_output', call_id: 'c1', output: [] }
			]
		});
		expect(hasPendingAssistantLeaf(history([answered]))).toBe(true);
	});
	it("checks the named reply's sibling columns too", () => {
		const h = history([reply('a', { done: true }), reply('b')]);
		expect(hasPendingAssistantLeaf(h, 'a')).toBe(true);
		expect(hasPendingAssistantLeaf(history([reply('a', { done: true })]), 'a')).toBe(false);
	});
});

describe('pendingAskUser', () => {
	const questions = [{ id: 'q1', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }];
	const ask = (extra: Record<string, unknown> = {}) => ({
		type: 'function_call',
		id: 'call_1',
		call_id: 'call_1',
		name: 'ask_user',
		arguments: JSON.stringify({ questions, allow_other: true, timeout_ms: 120000 }),
		status: 'pending',
		...extra
	});
	const history = (output: unknown[], currentId = 'a') =>
		({
			currentId,
			messages: {
				q: { id: 'q', parentId: null, childrenIds: ['a', 'b'], role: 'user', content: 'q' },
				a: { id: 'a', parentId: 'q', childrenIds: [], role: 'assistant', content: '', done: false, output },
				b: { id: 'b', parentId: 'q', childrenIds: [], role: 'assistant', content: 'other', done: true }
			}
		}) as unknown as History;

	it('finds the question a stored reply paused on, with its arguments parsed', () => {
		expect(pendingAskUser(history([{ type: 'message', content: [] }, ask()]))).toEqual({
			messageId: 'a',
			callId: 'call_1',
			questions,
			allowOther: true
		});
	});
	it('parses arguments stringified twice, and reads allow_other false', () => {
		const twice = JSON.stringify(JSON.stringify({ questions, allow_other: false }));
		expect(pendingAskUser(history([ask({ arguments: twice })]))).toMatchObject({ questions, allowOther: false });
	});
	it('ignores a question already answered, rejected or failed', () => {
		const out = { type: 'function_call_output', call_id: 'call_1', output: [] };
		expect(pendingAskUser(history([ask(), out]))).toBeNull();
		expect(pendingAskUser(history([ask({ status: 'completed' })]))).toBeNull();
		expect(pendingAskUser(history([ask({ status: 'rejected' })]))).toBeNull();
	});
	it('ignores other tools waiting for approval', () => {
		expect(pendingAskUser(history([ask({ name: 'bash' })]))).toBeNull();
	});
	it('looks only at the branch shown', () => {
		expect(pendingAskUser(history([ask()], 'b'))).toBeNull();
	});
	it('ignores a paused reply the conversation went on from', () => {
		const h = history([ask()]);
		h.messages.a.childrenIds = ['u2'];
		h.messages.u2 = { id: 'u2', parentId: 'a', childrenIds: [], role: 'user', content: 'next' } as never;
		h.currentId = 'u2';
		expect(pendingAskUser(h)).toBeNull();
	});
	it('gives no questions for arguments it cannot read, so the dialog still appears to be skipped', () => {
		expect(pendingAskUser(history([ask({ arguments: '{not json' })]))).toMatchObject({ questions: [] });
	});
});

describe('canContinue', () => {
	const reply = (output?: unknown[]) =>
		({ id: 'a', role: 'assistant', content: 'Before I start, a question.', done: true, output }) as never;
	it('offers Continue for a finished reply', () => {
		expect(canContinue(reply())).toBe(true);
	});
	it('does not offer it for a reply paused on a question or an approval, even once a load marked it done', () => {
		const call = (name: string) => ({ type: 'function_call', call_id: 'c1', name, status: 'pending' });
		expect(canContinue(reply([call('ask_user')]))).toBe(false);
		expect(canContinue(reply([call('bash')]))).toBe(false);
		expect(canContinue(reply([call('ask_user'), { type: 'function_call_output', call_id: 'c1', output: [] }]))).toBe(
			true
		);
	});
});

describe('replies that ended early (S3-D4)', () => {
	const reply = { id: 'a', parentId: 'u', childrenIds: [], role: 'assistant' as const, content: 'part', done: true };
	it('says why: the token limit, then a stop, else nothing', () => {
		expect(cutOffReason({ ...reply, finish_reason: 'length' })).toBe('length');
		expect(cutOffReason({ ...reply, finish_reason: 'max_output_tokens', stopped: true })).toBe('length');
		expect(cutOffReason({ ...reply, stopped: true })).toBe('stopped');
		expect(cutOffReason({ ...reply, finish_reason: 'stop' })).toBeNull();
		expect(cutOffReason({ ...reply, role: 'user', stopped: true })).toBeNull();
	});
	it('a stopped reply can still be continued, as before', () => {
		expect(canContinue({ ...reply, stopped: true })).toBe(true);
	});
	it('stopReplies finishes every reply to the prompt and marks the unfinished ones stopped', () => {
		const { h, userId, replyId } = conversation();
		const two = addResponses(h, userId, [{ id: 'b' }]).history;
		const other = two.messages[userId].childrenIds.find((c) => c !== replyId) ?? '';
		const r = stopReplies(updateMessage(two, replyId, { done: true }), userId);
		expect(r.messages[replyId].stopped).toBeUndefined();
		expect(r.messages[other]).toMatchObject({ done: true, stopped: true });
		expect(stopReplies(two, 'missing')).toBe(two);
	});
});

describe('context readings', () => {
	const ev = (message_id: string, type: string, data: unknown) => ({ chat_id: 'c', message_id, data: { type, data } });
	it('keeps the latest reading on the reply, from its events and its final completion', () => {
		let { h, replyId } = conversation();
		h = applyChatEvent(h, ev(replyId, 'chat:context', { used: 10, window: 100 })).history;
		expect(h.messages[replyId].context).toEqual({ used: 10, window: 100 });
		h = applyChatEvent(h, ev(replyId, 'chat:completion', { done: true, context: { used: 12, window: 100 } })).history;
		expect(h.messages[replyId].context).toEqual({ used: 12, window: 100 });
	});
});
