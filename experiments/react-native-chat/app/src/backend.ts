import { io, type Socket } from 'socket.io-client';
import type { Message } from './thread';

// The parts of the local-llm API this prototype uses, called as apps/web calls them.

export type Session = { server: string; token: string; name: string };
export type ChatRow = { id: string; title: string; updated_at: number };

/** The address to use, or why it cannot be: a password is only sent over HTTPS, or to this machine itself. */
export function serverAddress(typed: string): { url: string } | { error: string } {
	const text = typed.trim();
	const match = /^(https?):\/\/([^/?#@\s]+)\/?$/i.exec(/^\w+:\/\//.test(text) ? text : `https://${text}`);
	if (!match) return { error: 'Enter the address the web app opens at, such as https://laptop.example.ts.net.' };
	const [, scheme, host] = match;
	if (scheme.toLowerCase() === 'http' && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host))
		return { error: 'Use an https address: your password would be sent unprotected.' };
	return { url: `${scheme.toLowerCase()}://${host}` };
}

export class SignedOut extends Error {}
const ACCOUNT = '/api/v1/auths/';

async function call(server: string, path: string, token?: string, body?: unknown): Promise<any> {
	let res: Response;
	try {
		res = await fetch(server + path, {
			method: body === undefined ? 'GET' : 'POST',
			// The token goes in the header; sign-in's cookie would be a second copy, outside the keychain.
			credentials: 'omit',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				...(token ? { Authorization: `Bearer ${token}` } : {})
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		});
	} catch {
		throw new Error('The server could not be reached. Is the laptop on, and is Tailscale connected?');
	}
	const json = await res.json().catch(() => null);
	if (res.ok) return json;
	// The server also answers 401 for a chat that is gone, so ask it about the session itself.
	if (res.status === 401 && token) {
		if (path === ACCOUNT) throw new SignedOut('Your session ended. Sign in again.');
		await call(server, ACCOUNT, token);
		throw new Error('This was not found on the server. It may have been deleted.');
	}
	throw new Error(typeof json?.detail === 'string' ? json.detail : `The server answered with an error (${res.status}).`);
}

export async function signIn(server: string, email: string, password: string): Promise<Session> {
	const user = await call(server, '/api/v1/auths/signin', undefined, { email, password });
	return { server, token: user.token, name: user.name };
}

/** Ends the session on the server too, when it can be reached. */
export const signOut = (s: Session) => call(s.server, '/api/v1/auths/signout', s.token, {}).catch(() => null);

export const listChats = (s: Session, page: number): Promise<ChatRow[]> =>
	call(s.server, `/api/v1/chats/?page=${page}&include_folders=true&include_pinned=true`, s.token);

export const openChat = (s: Session, id: string) =>
	call(s.server, `/api/v1/chats/${encodeURIComponent(id)}`, s.token);

/** The model a new chat uses: the server's default, else the first one offered. */
export async function defaultModel(s: Session): Promise<string> {
	const [config, models] = await Promise.all([
		call(s.server, '/api/config', s.token),
		call(s.server, '/api/models', s.token)
	]);
	const ids: string[] = (models?.data ?? []).filter((m: any) => !m.info?.meta?.hidden).map((m: any) => m.id);
	const chosen = String(config?.default_models ?? '')
		.split(',')
		.map((id) => id.trim())
		.find((id) => ids.includes(id));
	const model = chosen ?? ids[0];
	if (!model) throw new Error('The server offers no model. Add one under Workspace > Models.');
	return model;
}

/** Asks for a reply, which arrives over the socket; answers with the chat's id, new or not. */
export async function requestReply(
	s: Session,
	o: { chatId: string | null; socketId: string; user: Message; reply: Message }
): Promise<string> {
	const res = await call(s.server, '/api/chat/completions', s.token, {
		stream: true,
		model: o.reply.model,
		params: {},
		features: {},
		session_id: o.socketId,
		chat_id: o.chatId ?? undefined,
		id: o.reply.id,
		message_ids: [{ model_id: o.reply.model, message_id: o.reply.id, modelIdx: 0 }],
		parent_id: o.user.parentId,
		user_message: o.user,
		background_tasks: o.chatId ? {} : { title_generation: true, tags_generation: true }
	});
	if (res?.error) throw new Error(typeof res.error === 'string' ? res.error : (res.error.message ?? 'The request failed.'));
	return res?.chat_id ?? o.chatId;
}

export const connect = (s: Session): Socket =>
	io(s.server, {
		path: '/ws/socket.io',
		transports: ['websocket'],
		auth: { token: s.token },
		reconnectionDelayMax: 5000
	});
