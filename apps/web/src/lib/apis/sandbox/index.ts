import { errorBody, errorDetail, requestError } from '@/lib/apis/errors';
import { VIEW_MAX_BYTES } from '@/lib/chat/workspaceTree';
import { WEBUI_API_BASE_URL } from '@/lib/constants';

export type SandboxStatus = { ready: boolean; reason: string | null };

/** Whether the sandbox engine can run, and if not, why (admin only). */
export const getSandboxStatus = async (token: string): Promise<SandboxStatus> => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/sandbox/status`, {
		method: 'GET',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			console.error(err);
			error = errorDetail(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

/**
 * An HTML sandbox output with its content-security policy in front, as text
 * for an iframe's `srcdoc` (GET /sandbox/outputs/{id}/html). The route answers
 * JSON so the document never renders on the app's origin; it refuses one over
 * its size limit with 413. A refusal throws the response's error body;
 * `signal` cancels the request (the reply left the page).
 */
export const getSandboxOutputHtml = async (token: string, id: string, signal?: AbortSignal): Promise<string> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/sandbox/outputs/${encodeURIComponent(id)}/html`, {
		headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
		credentials: 'include',
		signal
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw await errorBody(res);
	const body = (await res.json()) as { html?: unknown };
	if (typeof body?.html !== 'string') throw new Error('The server sent no document');
	return body.html;
};

/**
 * A response's start as text, at most `maxBytes` of it, decoded as UTF-8;
 * `truncated` when the body is longer. It stops reading at the cap, so a large
 * file is never fetched whole, and at once when `signal` aborts.
 */
async function readTextCapped(
	res: Response,
	maxBytes: number,
	signal?: AbortSignal
): Promise<{ text: string; truncated: boolean }> {
	const chunks: Uint8Array[] = [];
	let length = 0;
	let truncated = false;
	const reader = res.body?.getReader();
	if (reader) {
		while (length <= maxBytes) {
			if (signal?.aborted) {
				await reader.cancel().catch(() => {});
				signal.throwIfAborted();
			}
			const { value, done } = await reader.read();
			if (done) break;
			chunks.push(value);
			length += value.length;
		}
		truncated = length > maxBytes;
		if (truncated) await reader.cancel().catch(() => {});
	} else {
		const all = new Uint8Array(await res.arrayBuffer());
		chunks.push(all);
		length = all.length;
		truncated = length > maxBytes;
	}
	const bytes = new Uint8Array(Math.min(length, maxBytes));
	let at = 0;
	for (const chunk of chunks) {
		if (at >= bytes.length) break;
		const part = chunk.subarray(0, bytes.length - at);
		bytes.set(part, at);
		at += part.length;
	}
	// `stream: true` holds back a multi-byte character the cap cut in two instead of showing U+FFFD for it.
	// `ignoreBOM` keeps a leading byte-order mark in the text, so an edited file saves with it as it came.
	return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: truncated }), truncated };
}

/**
 * A sandbox output's start as text, at most `maxBytes` of it (GET
 * /files/{id}/content), decoded as UTF-8; `truncated` when the file is longer.
 * It stops reading at the cap, so a large file is never fetched whole, and
 * at once when `signal` aborts (the reply left the page).
 */
export const getSandboxOutputText = async (
	token: string,
	id: string,
	maxBytes: number,
	signal?: AbortSignal
): Promise<{ text: string; truncated: boolean }> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/files/${encodeURIComponent(id)}/content`, {
		headers: { Authorization: `Bearer ${token}` },
		credentials: 'include',
		signal
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw await errorBody(res);
	return readTextCapped(res, maxBytes, signal);
};

// The workspace cap and deletion dialog (owner decision Q15). Every route acts
// only on the signed-in user's own workspaces.

/** The query key of the pending workspace ids; invalidate it to ask again (a reply finishing may have hit the cap). */
export const PENDING_WORKSPACE_IDS_KEY = ['sandbox', 'pending-workspaces'] as const;

/** One file of a workspace, its path relative to `/workspace`. */
export type WorkspaceFile = {
	path: string;
	size: number;
	mtime: number;
	/** The name was cut short for showing (it ends in an ellipsis). */
	truncated?: boolean;
};

/** What a workspace holds: at most a few hundred files listed, and totals over all of them. */
export type WorkspaceContents = {
	files: WorkspaceFile[];
	file_count: number;
	total_bytes: number;
	/** False when part of it could not be read, so the totals may be short. */
	complete: boolean;
};

/** Another of the user's workspaces, which a `cap` request may remove instead. */
export type OtherWorkspace = { id: string; chat_id: string; chat_title: string | null; last_used_at: number };

/** A workspace whose deletion waits for the user's answer. */
export type PendingWorkspace = {
	id: string;
	chat_id: string;
	chat_title: string | null;
	/** `cap`: the user is at the workspace limit and another chat needs one; `expired`: unused too long. */
	reason: 'cap' | 'expired';
	since: number | null;
	created_at: number;
	last_used_at: number;
	contents: WorkspaceContents | null;
	contents_error: string | null;
	/** For `cap`: the chat whose new workspace waits, and the user's other workspaces. */
	waiting_chat_id?: string | null;
	waiting_chat_title?: string | null;
	workspaces?: OtherWorkspace[];
};

export type PendingWorkspaces = {
	pending: PendingWorkspace[];
	max_workspaces: number | null;
	retention_days: number | null;
};

const authHeaders = (token: string) => ({ Accept: 'application/json', Authorization: `Bearer ${token}` });

/**
 * The ids of the user's workspaces that wait for an answer (GET
 * /sandbox/pending/ids): one cheap query, asked on load and after each reply.
 * A body without a list of ids reads as none.
 */
export const getPendingWorkspaceIds = async (token: string, signal?: AbortSignal): Promise<string[]> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/sandbox/pending/ids`, {
		headers: authHeaders(token),
		credentials: 'include',
		signal
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw await errorBody(res);
	const body = (await res.json().catch(() => null)) as { ids?: unknown } | null;
	return Array.isArray(body?.ids) ? body.ids.filter((id): id is string => typeof id === 'string') : [];
};

/**
 * The user's workspaces that wait for an answer, each with its contents (GET
 * /sandbox/pending). Slow when several are listed: each listing may start a
 * helper VM on the server.
 */
export const getPendingWorkspaces = async (token: string, signal?: AbortSignal): Promise<PendingWorkspaces> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/sandbox/pending`, {
		headers: authHeaders(token),
		credentials: 'include',
		signal
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw await errorBody(res);
	const body = (await res.json()) as Partial<PendingWorkspaces> | null;
	return {
		pending: Array.isArray(body?.pending) ? body.pending : [],
		max_workspaces: body?.max_workspaces ?? null,
		retention_days: body?.retention_days ?? null
	};
};

/**
 * Answer a waiting workspace (POST /sandbox/pending/{id}): `keep` it, or
 * `remove` it; for a `cap` request, `workspace` names another of the user's
 * workspaces to remove instead. `since` is the request's `since` as shown: a
 * request that changed meanwhile is refused (409). A refusal throws the
 * response's error body.
 */
export const answerPendingWorkspace = async (
	token: string,
	id: string,
	action: 'remove' | 'keep',
	since: number,
	workspace?: string
): Promise<void> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/sandbox/pending/${encodeURIComponent(id)}`, {
		method: 'POST',
		headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
		credentials: 'include',
		body: JSON.stringify(workspace && workspace !== id ? { action, since, workspace } : { action, since })
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw await errorBody(res);
};

/** What POST /sandbox/outputs/{id}/write-back answered: written, or one of its two 409s, which the person can act on. */
export type WriteBackResult =
	| { status: 'written'; path: string; bytes: number }
	| { status: 'changed'; missing: boolean }
	| { status: 'busy' };

/**
 * Writes a saved version of a sandbox output over its own file in the chat's
 * workspace (POST /sandbox/outputs/{id}/write-back). The server picks the path
 * and takes the bytes from the stored version, so the body holds only `force`:
 * replace the file although it is not one this document held. A `changed` 409
 * (the file differs, or is gone: `missing`) and a `busy` 409 (a command is
 * running) are results; any other refusal throws the response's error body.
 */
export const writeBackOutput = async (token: string, id: string, force = false): Promise<WriteBackResult> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/sandbox/outputs/${encodeURIComponent(id)}/write-back`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
		credentials: 'include',
		body: JSON.stringify({ force })
	}).catch((err) => {
		throw requestError(err);
	});
	if (res.status === 409) {
		const body = (await res.json().catch(() => null)) as { code?: unknown; missing?: unknown } | null;
		if (body?.code === 'changed') return { status: 'changed', missing: body.missing === true };
		if (body?.code === 'busy') return { status: 'busy' };
		throw body ?? { detail: '409 Conflict' };
	}
	if (!res.ok) throw await errorBody(res);
	const body = (await res.json()) as { path?: unknown; bytes?: unknown };
	return { status: 'written', path: String(body.path ?? ''), bytes: Number(body.bytes ?? 0) };
};

// Browsing a chat's workspace (docs/plans/chat-visibility.md, Phase 4): one
// folder at a time, a file's bytes, a folder as a zip. A sub-agent's chat is
// answered with its parent's workspace by the server.

/**
 * A refusal of a workspace route, with its status: 409 while the agent holds
 * the workspace, 503 when there is no sandbox or it could not read, 404 for a chat whose
 * workspace cannot be opened, 413 for a zip over its cap. Its text is the
 * server's own words.
 */
export class WorkspaceRequestError extends Error {
	readonly status: number;
	constructor(status: number, detail: string) {
		super(detail);
		this.name = 'WorkspaceRequestError';
		this.status = status;
	}
	toString() {
		return this.message;
	}
}

/** The status of a refused workspace request, or null for any other failure (no answer, an abort). */
export const workspaceStatus = (error: unknown): number | null =>
	error instanceof WorkspaceRequestError ? error.status : null;

/**
 * A workspace route's answer, or its refusal as a WorkspaceRequestError; an
 * unanswered request is ServerUnreachableError. Each caller writes its URL
 * inline, so the frontend contract test can match it to its route.
 */
async function workspaceAnswer(request: Promise<Response>): Promise<Response> {
	const res = await request.catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) {
		const body = (await errorBody(res)) as { detail?: unknown } | null;
		const detail = typeof body?.detail === 'string' ? body.detail : `${res.status} ${res.statusText}`.trim();
		throw new WorkspaceRequestError(res.status, detail);
	}
	return res;
}

const workspaceInit = (token: string, accept: string, signal?: AbortSignal): RequestInit => ({
	headers: { Accept: accept, Authorization: `Bearer ${token}` },
	credentials: 'include',
	signal
});

/**
 * One folder of a chat's workspace (GET /sandbox/chats/{id}/tree?path=), as
 * the server sent it: `parseWorkspaceListing` reads it. The root is the empty
 * path. The first listing may start a stopped sandbox, and a busy one waits up
 * to 10 s on the server before its 409.
 */
export const getWorkspaceTree = async (
	token: string,
	chatId: string,
	path: string,
	signal?: AbortSignal
): Promise<unknown> => {
	const res = await workspaceAnswer(
		fetch(
			`${WEBUI_API_BASE_URL}/sandbox/chats/${encodeURIComponent(chatId)}/tree?path=${encodeURIComponent(path)}`,
			workspaceInit(token, 'application/json', signal)
		)
	);
	return res.json();
};

/** A workspace file's start as text, at most `maxBytes` of it (GET .../file?path=), as `getSandboxOutputText` reads an output. */
export const getWorkspaceFileText = async (
	token: string,
	chatId: string,
	path: string,
	maxBytes: number,
	signal?: AbortSignal
): Promise<{ text: string; truncated: boolean }> => {
	// The server refuses a file over the canvas's view limit by its size, before reading it.
	const limit = `&max_bytes=${VIEW_MAX_BYTES}`;
	const res = await workspaceAnswer(
		fetch(
			`${WEBUI_API_BASE_URL}/sandbox/chats/${encodeURIComponent(chatId)}/file?path=${encodeURIComponent(path)}${limit}`,
			workspaceInit(token, '*/*', signal)
		)
	);
	return readTextCapped(res, maxBytes, signal);
};

/**
 * A workspace file's bytes (GET .../file?path=), for an image to show or a
 * file to save. `view` asks for at most the canvas's view limit, which the
 * server checks by the file's size before reading it.
 */
export const getWorkspaceFileBlob = async (
	token: string,
	chatId: string,
	path: string,
	signal?: AbortSignal,
	view = false
): Promise<Blob> => {
	const limit = view ? `&max_bytes=${VIEW_MAX_BYTES}` : '';
	const res = await workspaceAnswer(
		fetch(
			`${WEBUI_API_BASE_URL}/sandbox/chats/${encodeURIComponent(chatId)}/file?path=${encodeURIComponent(path)}${limit}`,
			workspaceInit(token, '*/*', signal)
		)
	);
	return res.blob();
};

/**
 * A workspace page with its content-security policy in front, as text for an
 * iframe's `srcdoc` (GET .../file?path=&as=html), the same as an output's page.
 */
export const getWorkspaceHtml = async (
	token: string,
	chatId: string,
	path: string,
	signal?: AbortSignal
): Promise<string> => {
	const res = await workspaceAnswer(
		fetch(
			`${WEBUI_API_BASE_URL}/sandbox/chats/${encodeURIComponent(chatId)}/file?path=${encodeURIComponent(path)}&as=html`,
			workspaceInit(token, 'application/json', signal)
		)
	);
	const body = (await res.json()) as { document?: unknown; html?: unknown } | null;
	const page = body?.document ?? body?.html;
	if (typeof page !== 'string') throw new Error('The server sent no document');
	return page;
};

/** A workspace folder as a zip (GET .../zip?path=); the empty path is the whole workspace. 413 over 500 MiB. */
export const getWorkspaceZip = async (token: string, chatId: string, path: string): Promise<Blob> => {
	const res = await workspaceAnswer(
		fetch(
			`${WEBUI_API_BASE_URL}/sandbox/chats/${encodeURIComponent(chatId)}/zip?path=${encodeURIComponent(path)}`,
			workspaceInit(token, 'application/zip')
		)
	);
	return res.blob();
};
