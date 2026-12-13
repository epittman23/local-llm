import { describe, expect, it } from 'vitest';
import { parseContextReading } from './contextMeter';
import {
	agentsButtonText,
	applySubagentChange,
	durationText,
	lastStepLine,
	mergeSubagents,
	parseSubagentChange,
	parseSubagents,
	runningCount,
	type Subagent,
	subagentOf
} from './subagents';

const reading = (used: number) => ({
	used,
	window: 65536,
	threshold: 52000,
	breakdown: { system: 2000, messages: used - 2000 }
});
const serverRow = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	title: `Sub-agent: Check ${id}`,
	task: `Check ${id}`,
	mode: 'foreground',
	state: 'running',
	started_at: 1_765_000_000,
	duration: 75,
	context: reading(20000),
	last_step: null,
	...extra
});

describe('parseSubagents', () => {
	it('reads the rows the server lists, newest first as sent', () => {
		const rows = parseSubagents([
			serverRow('s2', { mode: 'background', last_step: { type: 'reasoning', id: 'r1' } }),
			serverRow('s1', { state: 'done', context: null })
		]);
		expect(rows).toEqual([
			{
				id: 's2',
				task: 'Check s2',
				mode: 'background',
				state: 'running',
				startedAt: 1_765_000_000,
				duration: 75,
				context: parseContextReading(reading(20000)),
				lastStep: { type: 'reasoning', id: 'r1' }
			},
			{
				id: 's1',
				task: 'Check s1',
				mode: 'foreground',
				state: 'done',
				startedAt: 1_765_000_000,
				duration: 75,
				context: null,
				lastStep: null
			}
		]);
	});

	it('takes anything that is not a list as no rows, and skips a row without an id', () => {
		expect(parseSubagents({ detail: 'Not found' })).toEqual([]);
		expect(parseSubagents(null)).toEqual([]);
		expect(parseSubagents([{ task: 'no id' }, serverRow('s1')]).map((r) => r.id)).toEqual(['s1']);
	});

	it('falls back to the title for a missing task, and to safe values for odd fields', () => {
		const [row] = parseSubagents([
			{ id: 's1', title: 'Sub-agent: Old', state: 'weird', duration: -3, started_at: 'x', last_step: [1] }
		]);
		expect(row).toMatchObject({
			task: 'Sub-agent: Old',
			mode: 'foreground',
			state: 'done',
			duration: 0,
			startedAt: 0,
			lastStep: null
		});
	});
});

describe('a chat:subagents event', () => {
	const rows = (): Subagent[] => parseSubagents([serverRow('s2'), serverRow('s1', { state: 'done' })]);

	it('is read as the sub-agent it names, with its state and reading when given', () => {
		expect(parseSubagentChange({ id: 's1', state: 'failed', context: reading(30000) })).toEqual({
			id: 's1',
			state: 'failed',
			context: parseContextReading(reading(30000))
		});
		expect(parseSubagentChange({ id: 's1', state: 'paused', context: { used: 0 } })).toEqual({ id: 's1' });
		expect(parseSubagentChange({ state: 'done' })).toBeNull();
		expect(parseSubagentChange(null)).toBeNull();
	});

	it('changes the row it names at once, and keeps what it does not carry', () => {
		const before = rows();
		const after = applySubagentChange(before, { id: 's2', state: 'cancelled' });
		expect(after[0]).toEqual({ ...before[0], state: 'cancelled' });
		expect(after[1]).toBe(before[1]);
		const read = applySubagentChange(after, { id: 's2', context: parseContextReading(reading(40000)) ?? undefined });
		expect(read[0]).toMatchObject({ state: 'cancelled', context: { used: 40000 } });
	});

	it('leaves the rows alone for a sub-agent not listed yet: the refetch brings it', () => {
		const before = rows();
		expect(applySubagentChange(before, { id: 's3', state: 'running' })).toBe(before);
	});
});

describe('mergeSubagents', () => {
	it("keeps a row's last known reading when the refetch has none", () => {
		const previous = parseSubagents([serverRow('s1', { context: reading(30000) })]);
		const next = parseSubagents([serverRow('s2'), serverRow('s1', { context: null, state: 'done' })]);
		const merged = mergeSubagents(previous, next);
		expect(merged[0]).toBe(next[0]);
		expect(merged[1]).toMatchObject({ id: 's1', state: 'done', context: { used: 30000 } });
	});

	it('takes the new reading over the old, and the list as it is the first time', () => {
		const previous = parseSubagents([serverRow('s1', { context: reading(30000) })]);
		const next = parseSubagents([serverRow('s1', { context: reading(45000) })]);
		expect(mergeSubagents(previous, next)[0].context?.used).toBe(45000);
		expect(mergeSubagents(undefined, next)).toBe(next);
	});
});

describe('words and figures', () => {
	it('counts the running ones for the header button, in words (WRD-5)', () => {
		const rows = parseSubagents([serverRow('a'), serverRow('b'), serverRow('c', { state: 'failed' })]);
		expect(runningCount(rows)).toBe(2);
		expect(agentsButtonText(2)).toBe('2 agents running');
		expect(agentsButtonText(1)).toBe('1 agent running');
		expect(agentsButtonText(0)).toBe('Agents');
	});

	it('says a duration in seconds, minutes and hours', () => {
		expect(durationText(0)).toBe('0 s');
		expect(durationText(45.4)).toBe('45 s');
		expect(durationText(60)).toBe('1 min');
		expect(durationText(192)).toBe('3 min 12 s');
		expect(durationText(3600)).toBe('1 h');
		expect(durationText(3840)).toBe('1 h 4 min');
	});
});

describe('lastStepLine', () => {
	it("titles the last step as the reply's own steps are", () => {
		const call = {
			type: 'function_call',
			id: 'c1',
			call_id: 'c1',
			name: 'bash',
			arguments: JSON.stringify({ command: 'pytest -q', description: 'Run the tests' }),
			status: 'in_progress'
		};
		expect(lastStepLine(call, true)).toEqual({ kind: 'command', title: 'Run the tests' });
		expect(lastStepLine({ type: 'reasoning', id: 'r1', status: 'in_progress' }, true)).toEqual({
			kind: 'reasoning',
			title: 'Thinking'
		});
		expect(lastStepLine({ type: 'open_webui:owner_message', id: 'o1', text: 'Stop after the plot' }, true)).toEqual({
			kind: 'owner',
			title: 'You: Stop after the plot'
		});
	});

	it('gives the first line of the text it was writing, and nothing before it has done anything', () => {
		const message = { type: 'message', id: 'm1', content: [{ type: 'output_text', text: 'The mean is 4.2.\nMore.' }] };
		expect(lastStepLine(message, false)).toEqual({ kind: 'text', title: 'The mean is 4.2.' });
		expect(lastStepLine(null, true)).toBeNull();
		expect(lastStepLine({ type: 'message', id: 'm2', content: [] }, true)).toBeNull();
	});
});

describe('subagentOf', () => {
	it("reads a sub-agent chat's parent from its meta, and nothing for another chat", () => {
		expect(
			subagentOf({ meta: { internal: true, type: 'subagent', parent_chat_id: 'p1', mode: 'background' } })
		).toEqual({ parentChatId: 'p1', mode: 'background' });
		expect(subagentOf({ meta: { type: 'subagent', parent_chat_id: 'p1' } })).toEqual({
			parentChatId: 'p1',
			mode: 'foreground'
		});
		expect(subagentOf({ meta: {} })).toBeNull();
		expect(subagentOf({ meta: { type: 'subagent' } })).toBeNull();
		expect(subagentOf(null)).toBeNull();
	});
});
