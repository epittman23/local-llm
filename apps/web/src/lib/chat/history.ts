import { processDetails } from '@/lib/markdown/content';
import { uuid } from '@/lib/utils/uuid';
import { applyResponseStreamEvent, getOutputText, type OutputItem } from './structuredOutput';
import { parseSubagentChange, type SubagentChange } from './subagents';
import { type PlanStep, parsePlan } from './tasks';

// A chat is a tree of messages (edits and regenerations are siblings), and
// `currentId` is the leaf being shown. Everything here is pure: each function
// returns a new history and never mutates the one it was given, so React sees
// every change. Ported from Chat.svelte, which mutated in place.

export type ChatFile = {
	type?: string;
	id?: string | null;
	url?: string;
	name?: string;
	content_type?: string;
	status?: string;
	size?: number;
	[k: string]: unknown;
};
export type Source = {
	source?: { id?: string; name?: string; url?: string; [k: string]: unknown };
	document?: string[];
	metadata?: Record<string, unknown>[];
	[k: string]: unknown;
};
export type Status = { action?: string; description?: string; done?: boolean; hidden?: boolean; [k: string]: unknown };

export type Message = {
	id: string;
	parentId: string | null;
	childrenIds: string[];
	role: 'user' | 'assistant' | 'system';
	content: string;
	timestamp?: number;
	done?: boolean;
	model?: string;
	modelName?: string;
	modelIdx?: number;
	models?: string[];
	files?: ChatFile[];
	error?: { content?: unknown } | null;
	output?: OutputItem[];
	sources?: Source[];
	statusHistory?: Status[];
	usage?: Record<string, unknown>;
	/** The context meter's latest reading for this reply (`chat:context`, lib/chat/contextMeter). */
	context?: Record<string, unknown>;
	followUps?: string[];
	code_executions?: { id: string; [k: string]: unknown }[];
	embeds?: unknown[];
	selectedModelId?: string;
	arena?: boolean;
	favorite?: boolean;
	originalContent?: string;
	annotation?: Record<string, unknown>;
	/** Stopped by the person before it finished (S3-D4); the server saves it too. */
	stopped?: boolean;
	/** Why the provider ended a streamed reply ('stop', 'length', ...), as the server saved it. */
	finish_reason?: string;
	[k: string]: unknown;
};
export type History = { messages: Record<string, Message>; currentId: string | null };

export const emptyHistory = (): History => ({ messages: {}, currentId: null });
const now = () => Math.floor(Date.now() / 1000);

/** The path from the root to `id`, oldest first. */
export function messagesList(history: History, id: string | null | undefined): Message[] {
	const list: Message[] = [];
	const seen = new Set<string>();
	let current = id ?? null;
	while (current && history.messages[current] && !seen.has(current)) {
		seen.add(current);
		list.push(history.messages[current]);
		current = history.messages[current].parentId;
	}
	return list.reverse();
}

export function updateMessage(
	history: History,
	id: string,
	patch: Partial<Message> | ((m: Message) => Partial<Message>)
): History {
	const m = history.messages[id];
	if (!m) return history;
	const next = typeof patch === 'function' ? patch(m) : patch;
	return { ...history, messages: { ...history.messages, [id]: { ...m, ...next } } };
}

/**
 * Every assistant reply marked done, for a chat with nothing generating. A
 * reply saved unfinished on a branch that is not current otherwise stayed
 * "generating" for good, and prompts queued behind it never sent (#150).
 * Returns `history` itself when nothing was unfinished.
 */
export function finishReplies(history: History): History {
	let out = history;
	for (const m of Object.values(history.messages))
		if (m.role === 'assistant' && !m.done) out = updateMessage(out, m.id, { done: true });
	return out;
}

/** Adds `message` under its parent and makes it current. */
function attach(history: History, message: Message): History {
	const messages = { ...history.messages, [message.id]: message };
	const parent = message.parentId ? messages[message.parentId] : null;
	if (parent) messages[parent.id] = { ...parent, childrenIds: [...parent.childrenIds, message.id] };
	return { messages, currentId: message.id };
}

export function addUserMessage(
	history: History,
	parentId: string | null,
	fields: { content: string; files?: ChatFile[]; models?: string[] }
): { history: History; id: string } {
	const id = uuid();
	const message: Message = {
		id,
		parentId,
		childrenIds: [],
		role: 'user',
		content: fields.content,
		files: fields.files?.length ? fields.files : undefined,
		models: fields.models,
		timestamp: now()
	};
	return { history: attach(history, message), id };
}

export type ModelRef = { id: string; name?: string };
export type ResponseTarget = { model_id: string; message_id: string; modelIdx: number };

/**
 * Adds an empty, not-done assistant reply for each model under `parentId`;
 * the last one becomes current. `modelIdx` pins a regenerated reply to its
 * column in a side-by-side chat.
 */
export function addResponses(
	history: History,
	parentId: string,
	models: ModelRef[],
	modelIdx?: number
): { history: History; targets: ResponseTarget[] } {
	let h = history;
	const targets: ResponseTarget[] = [];
	models.forEach((model, i) => {
		const idx = modelIdx ?? i;
		const id = uuid();
		h = attach(h, {
			id,
			parentId,
			childrenIds: [],
			role: 'assistant',
			content: '',
			done: false,
			model: model.id,
			modelName: model.name ?? model.id,
			modelIdx: idx,
			timestamp: now()
		});
		targets.push({ model_id: model.id, message_id: id, modelIdx: idx });
	});
	return { history: h, targets };
}

/** The ids at the same level as `message`: its parent's children, or the root messages. */
export function siblingsOf(history: History, message: Message): string[] {
	if (message.parentId) return history.messages[message.parentId]?.childrenIds ?? [message.id];
	return Object.values(history.messages)
		.filter((m) => m.parentId === null)
		.map((m) => m.id);
}

/** Shows `id` and, below it, the most recent branch at each level. */
export function showBranch(history: History, id: string): History {
	let current = id;
	const seen = new Set<string>();
	while (history.messages[current]?.childrenIds.length && !seen.has(current)) {
		seen.add(current);
		current = history.messages[current].childrenIds.at(-1)!;
	}
	return { ...history, currentId: current };
}

/**
 * Repairs a history read from the server (Chat.svelte's sanitizeHistory and
 * loadChat): drops junk entries, restores missing ids/children/parents/roles,
 * falls back to the newest leaf when `currentId` is broken, and marks every
 * assistant reply but the current one done, except one stored unfinished: a
 * multi-model sibling may still be generating. Once the chat has no task
 * running, finishReplies() finishes those.
 */
export function normalizeHistory(
	raw: Partial<History> | null | undefined,
	messages?: Partial<Message>[],
	currentMessageId?: string | null
): History {
	let history: History;
	if (raw?.messages && typeof raw.messages === 'object')
		history = { messages: { ...raw.messages }, currentId: raw.currentId ?? null };
	else {
		history = emptyHistory();
		let parent: string | null = null;
		for (const m of messages ?? []) {
			const id: string = (m.id as string) ?? uuid();
			history.messages[id] = {
				...(m as Message),
				id,
				parentId: (m.parentId as string | null) ?? parent,
				childrenIds: []
			};
			parent = id;
		}
		for (const m of Object.values(history.messages))
			if (m.parentId && history.messages[m.parentId]) history.messages[m.parentId].childrenIds.push(m.id);
		history.currentId = parent;
	}
	const msgs: Record<string, Message> = {};
	for (const [id, m] of Object.entries(history.messages)) {
		if (!m || typeof m !== 'object') continue;
		msgs[id] = {
			...m,
			id,
			childrenIds: Array.isArray(m.childrenIds) ? [...m.childrenIds] : [],
			content: typeof m.content === 'string' ? m.content : String(m.content ?? '')
		};
	}
	const parentOf: Record<string, string> = {};
	for (const [id, m] of Object.entries(msgs)) for (const c of m.childrenIds) parentOf[c] = id;
	for (const m of Object.values(msgs)) m.childrenIds = m.childrenIds.filter((c) => msgs[c]);

	let currentId = currentMessageId && msgs[currentMessageId] ? currentMessageId : history.currentId;
	if (!currentId || !msgs[currentId]?.role) {
		const leaves = Object.values(msgs).filter((m) => m.childrenIds.length === 0);
		leaves.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
		currentId = leaves[0]?.id ?? Object.keys(msgs)[0] ?? null;
	}
	for (const [id, m] of Object.entries(msgs)) {
		if (m.parentId === undefined || (m.parentId && !msgs[m.parentId])) m.parentId = parentOf[id] ?? null;
		if (!m.role) {
			const parent = m.parentId ? msgs[m.parentId] : null;
			m.role =
				parent?.role === 'user'
					? 'assistant'
					: parent?.role === 'assistant'
						? 'user'
						: m.model || m.usage || m.done !== undefined
							? 'assistant'
							: 'user';
		}
		if (m.role === 'assistant' && id !== currentId && m.done !== false) m.done = true;
	}
	return { messages: msgs, currentId };
}

/** The text of a backend error (FastAPI `detail`, OpenAI `error.message`/`error`, or `message`). */
export function errorText(error: unknown): string {
	if (!error) return '';
	if (typeof error === 'string') return error;
	const e = error as Record<string, any>;
	if ('detail' in e) return String(e.detail);
	if ('error' in e)
		return typeof e.error === 'object' && e.error && 'message' in e.error ? String(e.error.message) : String(e.error);
	if ('message' in e) return String(e.message);
	return '';
}

/** A reply marked failed: done, with the error shown in place (and the "searching knowledge" status dropped). */
export const failMessage = (m: Message, error: unknown): Partial<Message> => ({
	done: true,
	error: { content: `Uh-oh! There was an issue with the response.\n${errorText(error)}` },
	statusHistory: m.statusHistory?.filter((s) => s.action !== 'knowledge_search')
});

export type ChatEvent = { chat_id?: string; message_id?: string; data?: { type?: string; data?: any } };

/** Something the chat page must do in response to an event, beyond updating the history. */
export type ChatEffect =
	| { kind: 'done'; messageId: string; content: string }
	| { kind: 'error'; text: string }
	| { kind: 'reload' }
	| { kind: 'title'; title: string }
	| { kind: 'tags' }
	/** The chat has no running task; `messageId` is the reply the event was about. */
	| { kind: 'inactive'; messageId?: string }
	/** `current`: the cancelled reply is the current one or a sibling of it, not one a later send replaced. */
	| { kind: 'cancelled'; current: boolean }
	| { kind: 'notification'; level: string; content: string }
	/** The chat's plan (the `create_tasks` checklist) changed: the whole list as it now stands. */
	| { kind: 'plan'; plan: PlanStep[] }
	/** One of the chat's sub-agents started, changed state, finished or took a new context reading. */
	| { kind: 'subagents'; change: SubagentChange }
	| { kind: 'dialog'; type: 'confirmation' | 'input' | 'execute' | 'ask_user'; data: any };

/** Strips `<details>` blocks (reasoning, tool calls) from a finished reply: what is copied or spoken. */
export const visibleText = (m: Message) =>
	getOutputText(m.output) || m.content.replace(/<details[^>]*>[\s\S]*?<\/details>/gi, '').trim();

/**
 * Whether a reply waits on the user on purpose: a tool call pending approval
 * or an ask_user question, with no result yet. Such a reply is not done, and
 * its task has ended, by design (the server's own check in
 * drain_approved_tool_calls).
 */
function pausedForUser(m: Message): boolean {
	const items = Array.isArray(m.output) ? (m.output as Record<string, unknown>[]) : [];
	const answered = new Set(items.filter((i) => i.type === 'function_call_output').map((i) => i.call_id));
	return items.some(
		(i) =>
			i.type === 'function_call' &&
			['pending', 'queued', 'requires_approval'].includes(String(i.status)) &&
			!answered.has(i.call_id)
	);
}

export type PendingAskUser = {
	messageId: string;
	callId: string;
	questions: unknown[];
	allowOther: boolean;
};

/** Tool arguments as an object; the server may have stringified them more than once. */
function toolArguments(raw: unknown): Record<string, unknown> {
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

/**
 * The ask_user question the shown reply is waiting on, if any: the branch's
 * last message, paused on a `pending` ask_user call with no result yet
 * (Chat.svelte's findPendingAskUser). With native function calling the server
 * sends no `request:user_input` event; the question exists only in the reply's
 * output, so the page asks from there. A reply the conversation went on from
 * is not asked about: answering it would resume a reply in the middle of the
 * thread.
 */
export function pendingAskUser(history: History): PendingAskUser | null {
	const m = history.currentId ? history.messages[history.currentId] : null;
	if (m?.role !== 'assistant' || (m.childrenIds?.length ?? 0) > 0 || !Array.isArray(m.output)) return null;
	const items = m.output as Record<string, unknown>[];
	const answered = new Set(items.filter((i) => i.type === 'function_call_output').map((i) => i.call_id));
	const call = items.find(
		(i) =>
			i.type === 'function_call' &&
			i.name === 'ask_user' &&
			i.status === 'pending' &&
			Boolean(i.call_id ?? i.id) &&
			!answered.has(i.call_id ?? i.id)
	);
	if (!call) return null;
	const args = toolArguments(call.arguments);
	return {
		messageId: m.id,
		callId: String(call.call_id ?? call.id),
		questions: Array.isArray(args.questions) ? args.questions : [],
		allowOther: args.allow_other !== false
	};
}

/**
 * Whether a reply is still marked as being written with nothing after it: an
 * assistant leaf that is not done and is not paused for the user. With no
 * task left for the chat, such a reply missed its done event (#214).
 * `messageId` limits the check to that reply and its sibling columns; without
 * it, every reply counts.
 */
export function hasPendingAssistantLeaf(history: History, messageId?: string | null): boolean {
	const anchor = messageId ? history.messages[messageId] : undefined;
	const ids = anchor ? siblingsOf(history, anchor) : messageId ? [] : Object.keys(history.messages);
	return ids.some((id) => {
		const m = history.messages[id];
		return m?.role === 'assistant' && !m.done && (m.childrenIds?.length ?? 0) === 0 && !pausedForUser(m);
	});
}

/**
 * A message's files after a `files` event: the files it had, in order, with
 * each incoming one replacing the entry with its id (or, with no id, its url)
 * in place, and appended when new. Some senders send the whole list
 * (streamed images), others only their new files (a tool, an unsaved chat's
 * sandbox outputs); replacing the list would drop the earlier ones until a
 * reload. The server's copy (socket/main.py `merge_message_files`) adds an
 * entry unless an identical one is there; every sender re-sends identical
 * entries, so a reload shows the same files. An entry that is not an object
 * (from a plugin's event, say) is skipped, never thrown on.
 */
export function mergeFiles(existing: ChatFile[] | undefined, incoming: unknown): ChatFile[] | undefined {
	if (!Array.isArray(incoming)) return existing;
	const merged = [...(existing ?? [])];
	for (const file of incoming as unknown[]) {
		if (!file || typeof file !== 'object') continue;
		const { id, url } = file as ChatFile;
		const at = merged.findIndex((f) =>
			!f || typeof f !== 'object'
				? false
				: id
					? f.id === id
					: url
						? !f.id && f.url === url
						: JSON.stringify(f) === JSON.stringify(file)
		);
		if (at === -1) merged.push(file as ChatFile);
		else merged[at] = file as ChatFile;
	}
	return merged.length ? merged : undefined;
}

/**
 * Applies one `events` socket event (Chat.svelte's chatEventHandler and its
 * chat:completion / response:completion handlers) to the history. Events for
 * messages this history does not hold are ignored.
 */
export function applyChatEvent(history: History, event: ChatEvent): { history: History; effects: ChatEffect[] } {
	const type = event.data?.type ?? '';
	const data = event.data?.data;
	const effects: ChatEffect[] = [];
	if (type === 'chat:reload') return { history, effects: [{ kind: 'reload' }] };
	// The plan belongs to the chat, not to a message: it applies whichever reply sent it.
	if (type === 'chat:message:tasks') return { history, effects: [{ kind: 'plan', plan: parsePlan(data?.tasks) }] };
	// So do its sub-agents: the event names none of its messages.
	if (type === 'chat:subagents') {
		const change = parseSubagentChange(data);
		return { history, effects: change ? [{ kind: 'subagents', change }] : [] };
	}
	const id = event.message_id ?? '';
	const message = history.messages[id];
	if (!message) return { history, effects };
	let patch: Partial<Message> = {};

	switch (type) {
		case 'status':
			patch = { statusHistory: [...(message.statusHistory ?? []), data] };
			break;
		case 'chat:active':
			if (!data?.active) effects.push({ kind: 'inactive', messageId: id });
			break;
		case 'chat:completion': {
			const { done, choices, content, output, sources, selected_model_id, error, usage, context, finish_reason } =
				data ?? {};
			const m: Message = { ...message };
			if (output) {
				m.output = output;
				m.content = getOutputText(output);
			}
			if (error) {
				Object.assign(m, failMessage(m, error));
				effects.push({ kind: 'error', text: errorText(error) });
			}
			if (sources && !m.sources) m.sources = sources;
			if (choices && !output) {
				if (choices[0]?.message?.content) m.content += choices[0].message.content;
				else {
					const value = choices[0]?.delta?.content ?? '';
					if (!(m.content === '' && value === '\n')) m.content += value;
				}
			}
			if (content && !output) m.content = content;
			if (selected_model_id) {
				m.selectedModelId = selected_model_id;
				m.arena = true;
			}
			if (usage) m.usage = usage;
			if (context) m.context = context;
			if (finish_reason) m.finish_reason = finish_reason;
			if (done) {
				m.done = true;
				effects.push({ kind: 'done', messageId: id, content: visibleText(m) });
			}
			patch = m;
			break;
		}
		case 'response:completion': {
			const output = applyResponseStreamEvent(message.output ?? [], data);
			let content = message.content;
			if (data?.type === 'response.output_text.delta') {
				const value = data.delta ?? '';
				if (!(content === '' && value === '\n')) content += value;
			} else if (data?.type === 'response.completed' || data?.type?.endsWith('.done'))
				content = getOutputText(output) || content;
			patch = { output, content };
			break;
		}
		case 'chat:tasks:cancel': {
			const current = history.currentId ? history.messages[history.currentId] : undefined;
			effects.push({
				kind: 'cancelled',
				current: id === history.currentId || (Boolean(message.parentId) && current?.parentId === message.parentId)
			});
			if (id === history.currentId && message.parentId)
				return { history: stopReplies(history, message.parentId), effects };
			patch = message.done ? { done: true } : { done: true, stopped: true };
			break;
		}
		case 'chat:message:delta':
		case 'message':
			patch = { content: message.content + (data?.content ?? '') };
			break;
		case 'chat:message':
		case 'replace':
			patch = { content: data?.content ?? '' };
			break;
		case 'chat:message:files':
		case 'files':
			patch = { files: mergeFiles(message.files, data?.files) };
			break;
		case 'chat:message:embeds':
		case 'embeds':
			patch = { embeds: data?.embeds };
			break;
		case 'chat:message:error':
			patch = { error: data?.error };
			break;
		case 'chat:message:follow_ups':
			patch = { followUps: data?.follow_ups };
			break;
		case 'chat:context':
			patch = { context: data };
			break;
		case 'chat:message:favorite':
			patch = { favorite: data?.favorite };
			break;
		case 'chat:outlet': {
			let h = history;
			for (const msg of data?.messages ?? []) {
				const existing = h.messages[msg?.id];
				if (existing && existing.content !== msg.content) h = updateMessage(h, msg.id, rewrittenMessage(existing, msg));
			}
			return { history: h, effects };
		}
		case 'chat:title':
			effects.push({ kind: 'title', title: String(data ?? '') });
			break;
		case 'chat:tags':
			effects.push({ kind: 'tags' });
			break;
		case 'source':
		case 'citation':
			if (data?.type === 'code_execution') {
				const list = [...(message.code_executions ?? [])];
				const i = list.findIndex((x) => x.id === data.id);
				if (i === -1) list.push(data);
				else list[i] = data;
				patch = { code_executions: list };
			} else patch = { sources: [...(message.sources ?? []), data] };
			break;
		case 'notification':
			effects.push({ kind: 'notification', level: data?.type ?? 'info', content: String(data?.content ?? '') });
			break;
		case 'confirmation':
		case 'input':
		case 'execute':
			effects.push({ kind: 'dialog', type, data });
			break;
		case 'request:user_input':
			effects.push({ kind: 'dialog', type: 'ask_user', data });
			break;
		default:
			break;
	}
	return { history: Object.keys(patch).length ? updateMessage(history, id, patch) : history, effects };
}

/** The last reply is still being written: the input queues or stops instead of sending. */
export const isGenerating = (history: History) => {
	const m = history.currentId ? history.messages[history.currentId] : null;
	return Boolean(m && m.role === 'assistant' && !m.done);
};

/** What the server should see of a message list (temporary chats send the whole conversation). */
export function toApiMessages(list: Message[]): Record<string, unknown>[] {
	return list
		.map((m) => {
			if (m.output?.length && m.role === 'assistant') return { role: m.role, model: m.model, output: m.output };
			const images = (m.files ?? []).filter((f) => f.type === 'image' || (f.content_type ?? '').startsWith('image/'));
			const content = processDetails(m.content);
			if (m.role === 'user' && images.length)
				return {
					role: m.role,
					content: [
						{ type: 'text', text: content },
						...images.map((f) => ({ type: 'image_url', image_url: { url: f.url } }))
					]
				};
			return { role: m.role, content };
		})
		.filter(
			(m) =>
				m.role === 'user' ||
				(typeof m.content === 'string' ? m.content.trim() : true) ||
				(m as { output?: unknown[] }).output?.length
		);
}

export type Column = { modelIdx: number; messageIds: string[]; selected: number };

/**
 * The replies to a multi-model prompt as columns, one per model slot
 * (MultiResponseMessages.svelte): each column's regenerations in order, with
 * the one on the current path selected, else the latest.
 */
export function replyColumns(history: History, parentId: string): Column[] {
	const onPath = new Set(messagesList(history, history.currentId).map((m) => m.id));
	const byIdx = new Map<number, string[]>();
	for (const id of history.messages[parentId]?.childrenIds ?? []) {
		const m = history.messages[id];
		if (!m) continue;
		const idx = m.modelIdx ?? 0;
		byIdx.set(idx, [...(byIdx.get(idx) ?? []), id]);
	}
	return [...byIdx.entries()]
		.sort(([a], [b]) => a - b)
		.map(([modelIdx, messageIds]) => {
			const i = messageIds.findIndex((id) => onPath.has(id));
			return { modelIdx, messageIds, selected: i === -1 ? messageIds.length - 1 : i };
		});
}

/**
 * A reply's `output` after its text was edited. A streamed reply keeps what
 * the model said in `output`, which the next request (and the server's
 * replay of a saved chat), actions and auto-copy prefer over `content`, so an
 * edit that left it alone was shown but never reached the model (#211).
 *
 * The edit is to the reply's text, which is all `content` holds for such a
 * reply, so only the text items change: the message items become one item
 * holding the edited text, where the last of them was, and reasoning is
 * dropped (it argued for the text being replaced). Tool calls, their outputs
 * and code-interpreter runs stay as they were and where they were, so the
 * model still knows what ran. An edit to nothing leaves no message item. A
 * reply without `output` keeps none.
 */
function editedOutput(m: Message, content: string): OutputItem[] | undefined {
	if (!m.output?.length) return m.output;
	const text = processDetails(content).trim();
	let lastMessage = -1;
	m.output.forEach((item, i) => {
		if (item?.type === 'message') lastMessage = i;
	});
	const edited: OutputItem[] = text
		? [
				{
					type: 'message',
					id: (lastMessage >= 0 ? m.output[lastMessage].id : undefined) ?? `msg_${uuid().replaceAll('-', '')}`,
					role: 'assistant',
					status: 'completed',
					content: [{ type: 'output_text', text }]
				} as OutputItem
			]
		: [];
	const kept: OutputItem[] = [];
	m.output.forEach((item, i) => {
		if (i === lastMessage) kept.push(...edited);
		if (item?.type !== 'message' && item?.type !== 'reasoning') kept.push(item);
	});
	return lastMessage === -1 ? [...kept, ...edited] : kept;
}

/**
 * The patch for a message an action function or an outlet filter rewrote:
 * the new fields, with the old text kept as `originalContent`. The new text
 * goes into the message's `output` too, as an edit's does (`editedOutput`),
 * unless the rewrite brings an output of its own (not the one the message
 * had): the next request is built from `output`, so the model (and the next
 * action) would otherwise get the old text (#502).
 */
export function rewrittenMessage(existing: Message, rewrite: Partial<Message>): Partial<Message> {
	const content = rewrite.content;
	if (content === undefined || content === existing.content) return rewrite;
	const patch: Partial<Message> = { originalContent: existing.content, ...rewrite };
	// An outlet event sends the output back as it was when only the text changed.
	const ownOutput = rewrite.output !== undefined && JSON.stringify(rewrite.output) !== JSON.stringify(existing.output);
	if (!ownOutput && existing.output?.length) patch.output = editedOutput(existing, content);
	return patch;
}

/** Edits a message in place, keeping the previous text of a reply as `originalContent` (Messages.svelte's editMessage without submit). */
export function editContent(history: History, id: string, content: string, files?: ChatFile[]): History {
	const m = history.messages[id];
	if (!m) return history;
	if (m.role === 'user') return updateMessage(history, id, { content, ...(files ? { files } : {}) });
	return updateMessage(history, id, { originalContent: m.content, content, output: editedOutput(m, content) });
}

/** "Save As Copy" for a reply: a new sibling with the edited text, which becomes current. */
export function saveReplyAsCopy(history: History, id: string, content: string): History {
	const m = history.messages[id];
	if (!m) return history;
	const copy: Message = {
		...m,
		id: uuid(),
		childrenIds: [],
		files: undefined,
		content,
		output: editedOutput(m, content),
		timestamp: Math.floor(Date.now() / 1000)
	};
	const messages = { ...history.messages, [copy.id]: copy };
	if (m.parentId && messages[m.parentId])
		messages[m.parentId] = { ...messages[m.parentId], childrenIds: [...messages[m.parentId].childrenIds, copy.id] };
	return { messages, currentId: copy.id };
}

/**
 * Removes a message and its direct replies; their replies move up to the
 * message's parent, and the newest branch from there becomes current
 * (Messages.svelte's deleteMessage).
 */
export function deleteMessage(history: History, id: string): History {
	const target = history.messages[id];
	if (!target) return history;
	const messages = { ...history.messages };
	const children = target.childrenIds ?? [];
	const grandchildren = children.flatMap((c) => messages[c]?.childrenIds ?? []);
	const parentId = target.parentId;
	if (parentId && messages[parentId])
		messages[parentId] = {
			...messages[parentId],
			childrenIds: [...messages[parentId].childrenIds.filter((c) => c !== id), ...grandchildren]
		};
	for (const g of grandchildren) if (messages[g]) messages[g] = { ...messages[g], parentId };
	for (const d of [id, ...children]) delete messages[d];
	let next: string | null = parentId;
	let kids =
		next === null
			? Object.keys(messages).filter((k) => messages[k].parentId === null)
			: (messages[next]?.childrenIds ?? []);
	while (kids.length) {
		next = kids.at(-1)!;
		kids = messages[next]?.childrenIds ?? [];
	}
	return { messages, currentId: next };
}

/**
 * The replies to `parentId` marked done, and those still being written also
 * marked `stopped` (S3-D4): what Stop, or the server's cancel, leaves behind.
 */
export function stopReplies(history: History, parentId: string): History {
	let h = history;
	for (const c of history.messages[parentId]?.childrenIds ?? [])
		h = updateMessage(h, c, (m) => (m.done ? { done: true } : { done: true, stopped: true }));
	return h;
}

/** Why a finished reply ended early: the token limit, or Stop. Null for one that ended on its own. */
export function cutOffReason(m: Message): 'length' | 'stopped' | null {
	if (m.role !== 'assistant') return null;
	if (m.finish_reason === 'length' || m.finish_reason === 'max_output_tokens') return 'length';
	return m.stopped ? 'stopped' : null;
}

/** A reply stopped part-way can be continued. */
/**
 * Whether Continue Response is offered for a reply. Not for one paused on a
 * tool approval or an ask_user question: a load marks it done when no task is
 * running, and continuing it would run the model again past the unanswered
 * call.
 */
export const canContinue = (m: Message) =>
	m.role === 'assistant' && m.done !== false && !m.error && Boolean(m.content) && !pausedForUser(m);
