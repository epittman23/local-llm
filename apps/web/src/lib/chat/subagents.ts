// The Agents section (docs/plans/chat-visibility.md, Phase 3): a chat's sub-agents
// as `GET /api/v1/chats/{id}/subagents` lists them, kept current by the
// `chat:subagents` events on the parent chat's channel.

import { type ContextReading, parseContextReading } from './contextMeter';
import { currentStep, replySegments, type StepKind } from './replySteps';
import type { OutputItem } from './structuredOutput';

export type SubagentState = 'running' | 'done' | 'failed' | 'cancelled';
export type SubagentMode = 'foreground' | 'background';

export type Subagent = {
	id: string;
	/** What it was asked to do: its chat's title without the "Sub-agent: " prefix. */
	task: string;
	mode: SubagentMode;
	state: SubagentState;
	/** Epoch seconds. */
	startedAt: number;
	/** Seconds it has run, or ran. */
	duration: number;
	context: ContextReading | null;
	/** The last item of its reply's output, as stored or as it streams. */
	lastStep: OutputItem | null;
};

/** What one `chat:subagents` event says about one sub-agent: its state, its latest reading, or both. */
export type SubagentChange = { id: string; state?: SubagentState; context?: ContextReading };

const STATES = new Set<string>(['running', 'done', 'failed', 'cancelled']);
const isState = (v: unknown): v is SubagentState => typeof v === 'string' && STATES.has(v);
const seconds = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** The list as the server sent it; anything that is not a list (an error body) is no rows. */
export function parseSubagents(raw: unknown): Subagent[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((r): Subagent[] => {
		if (!r || typeof r !== 'object' || typeof (r as { id?: unknown }).id !== 'string') return [];
		const row = r as Record<string, unknown>;
		const task = typeof row.task === 'string' && row.task ? row.task : typeof row.title === 'string' ? row.title : '';
		const step = row.last_step;
		return [
			{
				id: row.id as string,
				task,
				mode: row.mode === 'background' ? 'background' : 'foreground',
				state: isState(row.state) ? row.state : 'done',
				startedAt: seconds(row.started_at),
				duration: seconds(row.duration),
				context: parseContextReading(row.context),
				lastStep: step && typeof step === 'object' && !Array.isArray(step) ? (step as OutputItem) : null
			}
		];
	});
}

/** A `chat:subagents` event's data; null when it names no sub-agent. */
export function parseSubagentChange(raw: unknown): SubagentChange | null {
	if (!raw || typeof raw !== 'object') return null;
	const d = raw as Record<string, unknown>;
	if (typeof d.id !== 'string' || !d.id) return null;
	const change: SubagentChange = { id: d.id };
	if (isState(d.state)) change.state = d.state;
	const context = parseContextReading(d.context);
	if (context) change.context = context;
	return change;
}

/** The rows with one event applied at once, before the refetch it also starts; a sub-agent not listed yet waits for that. */
export function applySubagentChange(rows: Subagent[], change: SubagentChange): Subagent[] {
	if (!rows.some((r) => r.id === change.id)) return rows;
	return rows.map((r) =>
		r.id === change.id
			? {
					...r,
					...(change.state ? { state: change.state } : {}),
					...(change.context ? { context: change.context } : {})
				}
			: r
	);
}

/** A refetched list, keeping a row's last known reading where the new one has none (a reading only events carried). */
export function mergeSubagents(previous: Subagent[] | undefined, next: Subagent[]): Subagent[] {
	if (!previous?.length) return next;
	const known = new Map(previous.map((r) => [r.id, r.context]));
	return next.map((r) => (r.context ? r : { ...r, context: known.get(r.id) ?? null }));
}

export const runningCount = (rows: Subagent[]) => rows.filter((r) => r.state === 'running').length;

/** What the header button says: the number running while any run (WRD-5), else the panel's name. */
export const agentsButtonText = (running: number) =>
	running ? `${running} agent${running === 1 ? '' : 's'} running` : 'Agents';

/** "45 s", "3 min 12 s", "1 h 4 min". */
export function durationText(total: number): string {
	const s = Math.max(0, Math.round(total));
	if (s < 60) return `${s} s`;
	const m = Math.floor(s / 60);
	if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
	const h = Math.floor(m / 60);
	return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

const MODE_WORDS: Record<SubagentMode, string> = { foreground: 'Foreground', background: 'Background' };
export const modeWord = (mode: SubagentMode) => MODE_WORDS[mode];

const STATE_WORDS: Record<SubagentState, string> = {
	running: 'Running',
	done: 'Done',
	failed: 'Failed',
	cancelled: 'Cancelled'
};
export const stateWord = (state: SubagentState) => STATE_WORDS[state];

/**
 * The sub-agent's last step as one line, titled as the reply's own steps are
 * (lib/chat/replySteps): a step's title, or the start of the text it was
 * writing. Null when it has done nothing yet.
 */
export function lastStepLine(
	item: OutputItem | null,
	running: boolean
): { kind: StepKind | 'text'; title: string } | null {
	if (!item) return null;
	const segment = replySegments([item], !running).at(-1);
	if (!segment) return null;
	if (segment.type === 'text') {
		const line = segment.text.trim().split('\n')[0] ?? '';
		return { kind: 'text', title: line.length > 120 ? `${line.slice(0, 119)}…` : line };
	}
	const step = currentStep(segment.steps);
	return { kind: step.kind, title: step.title };
}

/** What a sub-agent chat's record says of its parent; null for any other chat. */
export type SubagentOf = { parentChatId: string; mode: SubagentMode };
export function subagentOf(record: object | null | undefined): SubagentOf | null {
	const meta = (record as { meta?: unknown } | null | undefined)?.meta;
	if (!meta || typeof meta !== 'object') return null;
	const m = meta as Record<string, unknown>;
	if (m.type !== 'subagent' || typeof m.parent_chat_id !== 'string' || !m.parent_chat_id) return null;
	return { parentChatId: m.parent_chat_id, mode: m.mode === 'background' ? 'background' : 'foreground' };
}
