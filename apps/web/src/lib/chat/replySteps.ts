import { getMessageText, getReasoningText, getToolResultText, type OutputItem } from './structuredOutput';

/**
 * A reply's `output` as it happened, for showing inline: the text the model
 * wrote, and between those texts the steps it took (thinking, tool calls with
 * what they were given and what came back). Every step has a one-line title
 * that says what it did, so the run can be followed without opening anything.
 */

export type StepStatus = 'running' | 'done' | 'failed' | 'waiting' | 'queued' | 'denied' | 'unanswered';
export type StepKind =
	| 'reasoning'
	| 'command'
	| 'file'
	| 'search'
	| 'question'
	| 'code'
	| 'tool'
	| 'summary'
	| 'plan'
	| 'owner';

/** What a tool call returned, parsed from the JSON the sandbox tools answer with. */
export type StepResult =
	| { type: 'command'; exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
	| { type: 'error'; message: string }
	| { type: 'text'; text: string; language: string }
	| { type: 'none' };

export type Step = {
	id: string;
	kind: StepKind;
	name: string;
	title: string;
	/** The title is the command itself (the model gave no description): it is set as code. */
	codeTitle?: boolean;
	/** A short fact after the title: "11 s", "exit 1". */
	meta?: string;
	status: StepStatus;
	/** The reasoning text, for a thinking step. */
	reasoning?: string;
	/** What the tool was given, as Markdown (fenced code), ready to render. */
	input?: string;
	result: StepResult;
	/** Images a tool returned (the sandbox's `view` of a PNG), as data URIs. */
	images: string[];
	/** The call id, for a tool call that can be approved or denied. */
	callId?: string;
	/** The server is waiting on this call's approval: the one call a paused round asks about. */
	approvable: boolean;
};

export type ReplySegment = { type: 'text'; id: string; text: string } | { type: 'steps'; id: string; steps: Step[] };

const STEP_TYPES = new Set([
	'reasoning',
	'function_call',
	'open_webui:code_interpreter',
	'web_search_call',
	'file_search_call',
	'computer_call'
]);

/** A fenced block that no backtick run inside `text` can close early. */
export function fence(text: string, language = ''): string {
	const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const ticks = '`'.repeat(Math.max(3, longest + 1));
	return `${ticks}${language}\n${text.replace(/\n$/, '')}\n${ticks}`;
}

function parseArguments(raw: unknown): Record<string, unknown> {
	let value = raw;
	while (typeof value === 'string') {
		try {
			value = JSON.parse(value);
		} catch {
			break;
		}
	}
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const firstLine = (text: string) => text.trim().split('\n')[0] ?? '';
const clip = (text: string, n = 120) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

const EXTENSION_LANGUAGES: Record<string, string> = {
	py: 'python',
	js: 'javascript',
	ts: 'typescript',
	tsx: 'tsx',
	json: 'json',
	md: 'markdown',
	tex: 'latex',
	sh: 'bash',
	html: 'html',
	css: 'css',
	csv: 'csv',
	yaml: 'yaml',
	yml: 'yaml',
	toml: 'toml',
	sql: 'sql',
	r: 'r'
};
const languageOf = (path: string) => EXTENSION_LANGUAGES[path.split('.').pop()?.toLowerCase() ?? ''] ?? '';

/** "search_chats" → "Search chats". */
const humanize = (name: string) => {
	const words = name.replace(/[_-]+/g, ' ').trim();
	return words ? words[0].toUpperCase() + words.slice(1) : 'Tool';
};

/** Seconds a thinking step took: its own duration, else from its timestamps; null when unknown. */
export function reasoningSeconds(item: OutputItem): number | null {
	const duration = Number(item.duration);
	if (Number.isFinite(duration) && duration > 0) return Math.round(duration);
	const start = Number(item.started_at);
	const end = Number(item.ended_at);
	if (Number.isFinite(start) && Number.isFinite(end) && end >= start && item.ended_at != null) {
		return Math.max(1, Math.round(end - start));
	}
	return null;
}

export function parseResult(text: string): StepResult {
	if (!text.trim()) return { type: 'none' };
	const parsed = parseArguments(text);
	if (Object.keys(parsed).length) {
		if ('returncode' in parsed || 'stdout' in parsed || 'stderr' in parsed) {
			const code = parsed.returncode;
			return {
				type: 'command',
				exitCode: typeof code === 'number' ? code : null,
				stdout: str(parsed.stdout),
				stderr: str(parsed.stderr),
				timedOut: parsed.timed_out === true,
				truncated: parsed.truncated === true
			};
		}
		if (typeof parsed.error === 'string' && Object.keys(parsed).length <= 2) {
			return { type: 'error', message: parsed.error };
		}
		if (typeof parsed.content === 'string') {
			return { type: 'text', text: parsed.content, language: languageOf(str(parsed.path)) || 'text' };
		}
		if (typeof parsed.context === 'string') return { type: 'text', text: parsed.context, language: 'text' };
		return { type: 'text', text: JSON.stringify(parsed, null, 2), language: 'json' };
	}
	if (/^error\b/i.test(text.trim())) return { type: 'error', message: text.trim().replace(/^error:\s*/i, '') };
	return { type: 'text', text, language: 'text' };
}

function describeCall(
	name: string,
	args: Record<string, unknown>
): Pick<Step, 'kind' | 'title' | 'input' | 'codeTitle'> {
	const path = str(args.path);
	switch (name) {
		case 'bash': {
			const command = str(args.command);
			// The model's one-line account of the command reads better than its first line; the command stays in the input.
			const description = firstLine(str(args.description));
			return {
				kind: 'command',
				title: clip(description) || clip(firstLine(command)) || 'Command',
				codeTitle: !description && Boolean(command.trim()),
				input: fence(command, 'bash')
			};
		}
		case 'write_file':
			return {
				kind: 'file',
				title: `Wrote ${path || 'a file'}`,
				input: fence(str(args.content), languageOf(path))
			};
		case 'str_replace':
			return {
				kind: 'file',
				title: `Edited ${path || 'a file'}`,
				input: `Replaced\n\n${fence(str(args.old_str), languageOf(path))}\n\nwith\n\n${fence(str(args.new_str), languageOf(path))}`
			};
		case 'view': {
			const range = args.start_line ? ` (lines ${args.start_line}${args.end_line ? `–${args.end_line}` : ' on'})` : '';
			return { kind: 'file', title: `Viewed ${path || 'a file'}${range}` };
		}
		case 'search_web':
			return { kind: 'search', title: `Searched the web for "${clip(str(args.query), 80)}"` };
		case 'fetch_url':
			return { kind: 'search', title: `Read ${clip(str(args.url), 100)}` };
		case 'ask_user': {
			const questions = Array.isArray(args.questions) ? (args.questions as Record<string, unknown>[]) : [];
			const asked = questions.map((q) => str(q.header) || str(q.question)).filter(Boolean);
			return {
				kind: 'question',
				title: asked.length ? `Asked: ${clip(asked.join(' · '), 100)}` : 'Asked a question',
				input: questions.map((q) => `- ${str(q.question)}`).join('\n')
			};
		}
		default: {
			// The first short text argument says what the call was about (a query, a path, an id).
			const subject = Object.values(args).find((v): v is string => typeof v === 'string' && v.length <= 120);
			const rest = Object.keys(args).length ? fence(JSON.stringify(args, null, 2), 'json') : undefined;
			return { kind: 'tool', title: subject ? `${humanize(name)}: ${clip(subject, 80)}` : humanize(name), input: rest };
		}
	}
}

const PLAN_TOOLS = new Set(['create_tasks', 'update_task']);

/** A list the model gave or the tool returned: `tasks` itself, or a JSON string of it. */
function taskList(raw: unknown): Record<string, unknown>[] {
	let value = raw;
	if (typeof value === 'string') {
		try {
			value = JSON.parse(value);
		} catch {
			return [];
		}
	}
	return Array.isArray(value)
		? value.filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object')
		: [];
}

const UPDATE_TITLES: Record<string, (step: string) => string> = {
	completed: (step) => `${step} done`,
	in_progress: (step) => `Started ${step.toLowerCase()}`,
	pending: (step) => `${step} reopened`,
	cancelled: (step) => `Cancelled ${step.toLowerCase()}`
};

/**
 * The plan tools as one line each ("Made a plan of 7 steps", "Step 3 done"),
 * never their JSON. A step is named by its place in the list the tool
 * returned, since its id is a label the model chose; by its id when the
 * result has not come back.
 */
function describePlanCall(
	name: string,
	args: Record<string, unknown>,
	resultText: string
): Pick<Step, 'title' | 'input'> {
	if (name === 'create_tasks') {
		const steps = taskList(args.tasks)
			.map((t) => str(t.content).trim())
			.filter(Boolean);
		const n = steps.length;
		return {
			title: n ? `Made a plan of ${n} step${n === 1 ? '' : 's'}` : 'Made a plan',
			input: n ? steps.map((s, i) => `${i + 1}. ${s.replace(/\n+/g, ' ')}`).join('\n') : undefined
		};
	}
	const id = String(args.id ?? '');
	const status = str(args.status).toLowerCase() || 'completed';
	const listed = taskList(parseArguments(resultText).tasks);
	const index = listed.findIndex((t) => String(t.id ?? '') === id);
	const step = index >= 0 ? `Step ${index + 1}` : id ? `Step ${clip(id, 40)}` : 'A step';
	const content = index >= 0 ? str(listed[index].content).trim() : '';
	const title = (UPDATE_TITLES[status] ?? UPDATE_TITLES.completed)(step);
	return { title: content ? `${title}: ${clip(content, 80)}` : title };
}

function toolStep(item: OutputItem, result: OutputItem | undefined, replyDone: boolean, movedOn: boolean): Step {
	const name = item.name ?? '';
	const args = parseArguments(item.arguments);
	const resultText = getToolResultText(result);
	const planned = PLAN_TOOLS.has(name);
	let parsed = parseResult(resultText);
	const { kind, title, input, codeTitle } = planned
		? {
				kind: 'plan' as const,
				// A call that failed changed nothing: no "Step 3 done" for a step it never marked.
				...(parsed.type === 'error' && name === 'update_task'
					? { title: 'Tried to update the plan' }
					: describePlanCall(name, args, resultText))
			}
		: describeCall(name, args);
	// The plan tools answer with the whole list, which the plan above the composer already shows.
	if (planned && parsed.type !== 'error') parsed = { type: 'none' };
	const images = (result?.output ?? [])
		// Only inline images: a URL elsewhere (an imported chat) would be fetched from a third party.
		.filter(
			(p) => p?.type === 'input_image' && typeof p.image_url === 'string' && p.image_url.startsWith('data:image/')
		)
		.map((p) => p.image_url as string);
	const callStatus = String(item.status ?? '');
	let status: StepStatus;
	// A paused round (pause_for_tool_approval) marks its first unresolved call `pending`
	// and the rest `queued`; an approved call stays `queued` until the resumed reply runs it.
	if (callStatus === 'rejected' || result?.status === 'rejected') status = 'denied';
	else if (result) status = parsed.type === 'error' || callStatus === 'failed' ? 'failed' : 'done';
	// A call still marked pending in a reply that went on past it was never answered.
	else if (callStatus === 'pending' || callStatus === 'requires_approval') status = movedOn ? 'unanswered' : 'waiting';
	else if (callStatus === 'queued') status = item.approved === true ? 'running' : movedOn ? 'unanswered' : 'queued';
	else if (callStatus === 'failed' || callStatus === 'incomplete') status = 'failed';
	else status = replyDone ? 'unanswered' : 'running';
	// An answered question: the answer is the result, as the person gave it.
	if (name === 'ask_user' && result && parsed.type === 'text') {
		const answer = parseArguments(parsed.text);
		if (answer.status === 'cancelled' || answer.timed_out) status = 'unanswered';
	}
	const meta =
		parsed.type === 'command' && parsed.exitCode !== null && parsed.exitCode !== 0
			? `exit ${parsed.exitCode}`
			: parsed.type === 'command' && parsed.timedOut
				? 'timed out'
				: undefined;
	// While a call's arguments are still streaming in there is nothing to name yet.
	const preparing = status === 'running' && !Object.keys(args).length;
	return {
		id: item.id ?? item.call_id ?? '',
		kind,
		name,
		title: preparing
			? `Preparing ${name === 'bash' ? 'a command' : planned ? 'the plan' : humanize(name).toLowerCase()}`
			: title,
		codeTitle: Boolean(codeTitle) && !preparing,
		meta,
		status,
		input,
		result: parsed,
		images,
		callId: item.call_id ?? item.id,
		approvable: status === 'waiting' && name !== 'ask_user'
	};
}

function otherStep(item: OutputItem, isLast: boolean, replyDone: boolean): Step {
	const finished = ['completed', 'failed', 'incomplete'].includes(String(item.status)) || !isLast || replyDone;
	const status: StepStatus = finished ? (item.status === 'failed' ? 'failed' : 'done') : 'running';
	if (item.type === 'reasoning') {
		const seconds = reasoningSeconds(item);
		return {
			id: item.id ?? '',
			kind: 'reasoning',
			name: 'reasoning',
			title: status === 'running' ? 'Thinking' : 'Thought',
			meta: status === 'running' || seconds === null ? undefined : `${seconds} s`,
			status,
			reasoning: getReasoningText(item),
			result: { type: 'none' },
			images: [],
			approvable: false
		};
	}
	if (item.type === 'open_webui:code_interpreter') {
		const code = str(item.code);
		const output = item.output as unknown;
		const run =
			output && typeof output === 'object' && !Array.isArray(output) ? (output as Record<string, unknown>) : null;
		return {
			id: item.id ?? '',
			kind: 'code',
			name: 'code_interpreter',
			title: status === 'running' ? 'Running code' : 'Ran code',
			status,
			input: code ? fence(code, str(item.lang) || 'python') : undefined,
			// The sandbox answers {stdout, stderr, result}: shown like a command's output.
			result:
				run && ('stdout' in run || 'stderr' in run)
					? {
							type: 'command',
							exitCode: null,
							stdout: [str(run.stdout), str(run.result)].filter(Boolean).join('\n'),
							stderr: str(run.stderr),
							timedOut: false,
							truncated: false
						}
					: typeof output === 'string' && output
						? { type: 'text', text: output, language: 'text' }
						: run
							? { type: 'text', text: JSON.stringify(run, null, 2), language: 'json' }
							: { type: 'none' },
			images: [],
			approvable: false
		};
	}
	const action = (item.action ?? {}) as Record<string, unknown>;
	const queries = [...(Array.isArray(action.queries) ? action.queries : []), action.query, ...(item.queries ?? [])]
		.filter((q): q is string => typeof q === 'string' && q !== '')
		.join(', ');
	const label =
		item.type === 'web_search_call'
			? 'Searched the web'
			: item.type === 'file_search_call'
				? 'Searched files'
				: 'Used the computer';
	return {
		id: item.id ?? '',
		kind: item.type === 'computer_call' ? 'tool' : 'search',
		name: item.type ?? 'tool',
		title: queries ? `${label} for "${clip(queries, 80)}"` : label,
		status,
		result: { type: 'none' },
		images: [],
		approvable: false
	};
}

/**
 * A summary the server wrote of the reply's earlier steps to keep it inside
 * the model's context window (in-reply compaction). The steps it stands for
 * stay shown above it; it opens to show what the model was given instead.
 */
function summaryStep(item: OutputItem): Step {
	const summary = str(item.text);
	return {
		id: item.id ?? '',
		kind: 'summary',
		name: 'steps_summary',
		title: 'Earlier steps summarized',
		status: 'done',
		reasoning: summary || undefined,
		result: { type: 'none' },
		images: [],
		approvable: false
	};
}

/**
 * A message the owner sent a sub-agent while it ran (the Agents tab's steer):
 * it read it before its next step. Titled with the message's first line; it
 * opens to the whole message.
 */
function ownerStep(item: OutputItem): Step {
	const text = str(item.text);
	return {
		id: item.id ?? '',
		kind: 'owner',
		name: 'owner_message',
		title: `You: ${clip(firstLine(text), 100) || 'a message'}`,
		status: 'done',
		input: text || undefined,
		result: { type: 'none' },
		images: [],
		approvable: false
	};
}

/** The reply's output, in order: its texts, and the runs of steps between them. */
export function replySegments(output: OutputItem[] = [], replyDone = true): ReplySegment[] {
	const results: Record<string, OutputItem> = {};
	for (const item of output) if (item?.type === 'function_call_output' && item.call_id) results[item.call_id] = item;

	const segments: ReplySegment[] = [];
	let run: Step[] = [];
	const flush = () => {
		if (run.length) segments.push({ type: 'steps', id: `steps-${segments.length}`, steps: run });
		run = [];
	};
	// A reply has gone on past a call when the model wrote or thought again after it;
	// a sibling call of the same round does not count.
	const lastTextOrThought = output.findLastIndex(
		(item) => item?.type === 'reasoning' || (item?.type === 'message' && getMessageText(item).trim() !== '')
	);
	output.forEach((item, index) => {
		if (!item || item.type === 'function_call_output') return;
		const isLast = index === output.length - 1;
		if (item.type === 'function_call') {
			run.push(toolStep(item, results[item.call_id ?? item.id ?? ''], replyDone, index < lastTextOrThought));
		} else if (item.type === 'open_webui:steps_summary') {
			run.push(summaryStep(item));
		} else if (item.type === 'open_webui:owner_message') {
			// On its own line, never folded into a chain of the model's steps.
			flush();
			run.push(ownerStep(item));
			flush();
		} else if (STEP_TYPES.has(item.type ?? '')) {
			run.push(otherStep(item, isLast, replyDone));
		} else {
			const text = getMessageText(item);
			if (!text.trim()) return;
			flush();
			segments.push({ type: 'text', id: item.id ?? `text-${index}`, text });
		}
	});
	flush();
	return segments;
}

/**
 * The step a chain of steps is at: the running one, else one waiting on the
 * person, else the last thing it did. A finished chain nearly always ends in
 * the thought before the next text, so its last action (a command, a file)
 * names it better than "Thought".
 */
export function currentStep(steps: Step[]): Step {
	return (
		steps.find((s) => s.status === 'running') ??
		steps.find((s) => s.status === 'waiting' || s.status === 'queued') ??
		steps.findLast((s) => s.kind !== 'reasoning') ??
		steps[steps.length - 1]
	);
}

/** What a reply that is being written is doing now: nothing yet, writing text, or a kind of step. */
export type ReplyActivity = 'starting' | 'between' | 'writing' | StepKind;

/**
 * What the reply's spinner shows while it is written. Null when the reply is
 * paused on the person (a call waiting for approval or an answer): nothing is
 * being worked on then.
 */
export function replyActivity(output: OutputItem[] = []): ReplyActivity | null {
	const segments = replySegments(output, false);
	const steps = segments.flatMap((s) => (s.type === 'steps' ? s.steps : []));
	if (steps.some((s) => s.status === 'waiting' || s.status === 'queued')) return null;
	const last = segments.at(-1);
	if (!last) return 'starting';
	if (last.type === 'text') return 'writing';
	const running = last.steps.find((s) => s.status === 'running');
	return running ? running.kind : 'between';
}
