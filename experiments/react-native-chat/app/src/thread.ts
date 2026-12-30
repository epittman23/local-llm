// A chat as the server stores it (a tree of messages with one branch shown),
// and what each socket event does to it. No React and no network, so it can be
// run anywhere; the web app's lib/chat/history.ts is the full version.

export type Message = {
	id: string;
	parentId: string | null;
	childrenIds: string[];
	role: 'user' | 'assistant';
	content: string;
	timestamp: number;
	model?: string;
	models?: string[];
	done?: boolean;
	error?: string;
};
export type Thread = { messages: Record<string, Message>; currentId: string | null };
export type ServerEvent = { chat_id?: string; message_id?: string; data?: { type?: string; data?: any } };

export const EMPTY: Thread = { messages: {}, currentId: null };

export function errorText(error: any): string {
	const text = typeof error === 'string' ? error : (error?.content ?? error?.detail ?? error?.error?.message ?? error?.error ?? error?.message);
	return typeof text === 'string' && text ? text : 'The reply failed.';
}

/** The words of a reply's structured output; its reasoning and tool calls are left out. */
export const outputText = (output: any[]): string =>
	output
		.filter((item) => item?.type === 'message')
		.map((item) => (item.content ?? []).map((part: any) => part?.text ?? '').join(''))
		.filter((text) => text.trim())
		.join('\n');

/** A stored chat's history, with only what this app shows. */
export function readThread(record: any): Thread {
	const history = record?.chat?.history;
	const messages: Record<string, Message> = {};
	for (const m of Object.values<any>(history?.messages ?? {}))
		messages[m.id] = {
			...m,
			childrenIds: m.childrenIds ?? [],
			parentId: m.parentId ?? null,
			content: (Array.isArray(m.output) && outputText(m.output)) || (typeof m.content === 'string' ? m.content : ''),
			// A failed reply is stored as not done.
			done: Boolean(m.done || m.error),
			error: m.error ? errorText(m.error) : undefined
		};
	return { messages, currentId: history?.currentId ?? null };
}

/** The branch on screen, oldest first. */
export function branch(thread: Thread): Message[] {
	const path: Message[] = [];
	const seen = new Set<string>();
	let id = thread.currentId;
	while (id && thread.messages[id] && !seen.has(id)) {
		seen.add(id);
		path.unshift(thread.messages[id]);
		id = thread.messages[id].parentId;
	}
	return path;
}

function attach(thread: Thread, message: Message): Thread {
	const messages = { ...thread.messages, [message.id]: message };
	const parent = message.parentId ? messages[message.parentId] : undefined;
	if (parent) messages[parent.id] = { ...parent, childrenIds: [...parent.childrenIds, message.id] };
	return { messages, currentId: message.id };
}

/** Adds a question and the empty reply that will stream into. */
export function ask(thread: Thread, text: string, model: string, ids: { user: string; reply: string }, now: number) {
	const user: Message = {
		id: ids.user,
		parentId: thread.currentId,
		childrenIds: [],
		role: 'user',
		content: text,
		timestamp: now,
		models: [model]
	};
	const reply: Message = {
		id: ids.reply,
		parentId: ids.user,
		childrenIds: [],
		role: 'assistant',
		content: '',
		timestamp: now,
		model,
		done: false
	};
	return { thread: attach(attach(thread, user), reply), user, reply };
}

const patch = (thread: Thread, id: string, change: Partial<Message>): Thread =>
	thread.messages[id]
		? { ...thread, messages: { ...thread.messages, [id]: { ...thread.messages[id], ...change } } }
		: thread;

export const fail = (thread: Thread, id: string, error: unknown) =>
	patch(thread, id, { done: true, error: errorText(error) });

/** Whether an event holds a whole state, not one more piece: safe to apply twice, or on a newer copy. */
export const isWhole = (event: ServerEvent) =>
	!['response:completion', 'chat:message:delta', 'message'].includes(event.data?.type ?? '') &&
	!event.data?.data?.choices;

/** Applies one `events` message. One for a message this thread does not hold changes nothing. */
export function apply(thread: Thread, event: ServerEvent): Thread {
	const message = thread.messages[event.message_id ?? ''];
	if (!message) return thread;
	const data = event.data?.data ?? {};
	switch (event.data?.type) {
		case 'chat:completion': {
			let content = message.content;
			if (data.output) content = outputText(data.output);
			else if (data.content) content = data.content;
			else content += data.choices?.[0]?.message?.content ?? data.choices?.[0]?.delta?.content ?? '';
			const next = patch(thread, message.id, { content, done: message.done || Boolean(data.done) });
			return data.error ? fail(next, message.id, data.error) : next;
		}
		// How text streams; the reasoning's deltas have another type.
		case 'response:completion':
			return data.type === 'response.output_text.delta'
				? patch(thread, message.id, { content: message.content + (data.delta ?? '') })
				: thread;
		case 'chat:message:delta':
		case 'message':
			return patch(thread, message.id, { content: message.content + (data.content ?? '') });
		case 'chat:message':
		case 'replace':
			return patch(thread, message.id, { content: data.content ?? '' });
		case 'chat:message:error':
			return fail(thread, message.id, data.error ?? data);
		case 'chat:tasks:cancel':
			return patch(thread, message.id, { done: true });
		default:
			return thread;
	}
}
