import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { toastFailure } from '@/components/common/failureToast';
import { isNotFound } from '@/components/common/Gone';
import { chatAction, generateTags, getTaskIdsByChatId, stopTask, stopTasksByChatId } from '@/lib/apis';
import { compactChatById, deleteChatMessageById, getChatById, updateChatById } from '@/lib/apis/chats';
import { latestContext, parseContextReading, tokensText } from '@/lib/chat/contextMeter';
import { createNewFeedback, deleteFeedbackById, updateFeedbackById } from '@/lib/apis/evaluations';
import { generateOpenAIChatCompletion } from '@/lib/apis/openai';
import { PENDING_WORKSPACE_IDS_KEY } from '@/lib/apis/sandbox';
import { getAndUpdateUserLocation } from '@/lib/apis/users';
import { annotate, type FeedbackDetails, feedbackItem } from '@/lib/chat/feedback';
import {
	addResponses,
	addUserMessage,
	applyChatEvent,
	type ChatEffect,
	type ChatEvent,
	type ChatFile,
	deleteMessage,
	editContent,
	emptyHistory,
	errorText,
	failMessage,
	finishReplies,
	type History,
	hasPendingAssistantLeaf,
	isGenerating,
	type Message,
	messagesList,
	normalizeHistory,
	rewrittenMessage,
	saveReplyAsCopy,
	stopReplies,
	updateMessage
} from '@/lib/chat/history';
import {
	completionBody,
	type FeatureToggles,
	isTemporaryChatId,
	pathFiles,
	promptVariables,
	requestFeatures,
	temporaryChatId
} from '@/lib/chat/request';
import { getOutputText } from '@/lib/chat/structuredOutput';
import { type PlanStep, parsePlan } from '@/lib/chat/tasks';
import { WEBUI_BASE_URL } from '@/lib/constants';
import { useUserSettings } from '@/lib/settings/userSettings';
import { useSocket } from '@/lib/socket/SocketProvider';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { copyToClipboard } from '@/lib/utils';
import { uuid } from '@/lib/utils/uuid';
import { switchesRecord } from './chatSwitches';
import { patchCachedChat } from './sidebar/useChatList';
import { uploadCountLimit } from './useAttachments';
import type { ChatModel } from './useModels';
import { applySubagentEvent } from './useSubagents';

export const CHAT_LIST_KEY = ['chats'] as const;

export type ChatRecord = {
	id: string;
	title?: string;
	chat?: Record<string, any>;
	tags?: string[];
	pinned?: boolean;
	folder_id?: string | null;
	archived?: boolean;
	share_id?: string | null;
	current_message_id?: string | null;
	[k: string]: unknown;
};
export type ServerDialog = {
	type: 'confirmation' | 'input' | 'execute' | 'ask_user';
	data: any;
	reply: (value: unknown) => void;
};
/** `models`: the chat's models when it was queued, used even if another chat's are selected when it goes (#218). */
type Queued = { id: string; prompt: string; files: ChatFile[]; modelId?: string; models?: string[] };

/**
 * One open chat (Chat.svelte's state and its load/send/stream/stop cycle):
 *
 * - `chatId` is the route's, or the id the server assigned to a chat started
 *   here (the URL is then replaced, without reloading what is on screen).
 * - Sending adds the user message and an empty reply per model, then POSTs
 *   /api/chat/completions with this socket's session id; the reply streams
 *   back as `events` on the socket and goes through `applyChatEvent`.
 * - A prompt sent while a reply is still being written is queued (the
 *   user's "message queue" setting, on by default) and sent when it ends.
 */
/** One completion request: Stop sets `stopped`, `posted` once its POST is out; `settled` resolves once it is done with its tasks. */
type ChatRequest = { stopped: boolean; posted: boolean; settled: Promise<void>; settle: () => void };

export function useChatSession({
	routeChatId,
	folderId,
	models,
	selectedModels,
	temporary,
	toggles,
	toolIds
}: {
	routeChatId: string | null;
	folderId: string | null;
	models: ChatModel[];
	selectedModels: string[];
	temporary: boolean;
	toggles: FeatureToggles;
	toolIds: string[];
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const user = useAuthStore((s) => s.user);
	const config = useConfigStore((s) => s.config);
	const { settings } = useUserSettings();
	const { socket } = useSocket();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	// Read at the move to /c/<id>, so the canvas a person opened meanwhile (?canvas=) survives it.
	const location = useLocation();
	const searchRef = useRef(location.search);
	searchRef.current = location.search;

	const [history, setHistoryState] = useState<History>(emptyHistory);
	const [chat, setChat] = useState<ChatRecord | null>(null);
	const [title, setTitle] = useState('');
	const [params, setParams] = useState<Record<string, any>>({});
	const [loading, setLoading] = useState(Boolean(routeChatId));
	/**
	 * Why the route's chat could not be opened: it is not there (or not this
	 * user's: the server answers both alike), or the load failed and may work
	 * when tried again. The page says so in place, keeping the URL (NAV-3, STA-4).
	 */
	const [missing, setMissing] = useState<{ kind: 'not-found' | 'failed'; error: unknown } | null>(null);
	const [taskIds, setTaskIds] = useState<string[] | null>(null);
	/** The model's plan for this chat (`create_tasks`), shown above the composer. */
	const [plan, setPlan] = useState<PlanStep[]>([]);
	const [queue, setQueue] = useState<Queued[]>([]);
	const queueRef = useRef(queue);
	queueRef.current = queue;
	/** The queues of chats left with prompts still waiting, sent when that chat is open again (#218). */
	const leftQueues = useRef(new Map<string, Queued[]>());
	const [dialog, setDialogState] = useState<ServerDialog | null>(null);
	const dialogRef = useRef<ServerDialog | null>(null);
	const setDialog = useCallback((d: ServerDialog | null) => {
		dialogRef.current = d;
		setDialogState(d);
	}, []);

	const historyRef = useRef(history);
	/** The documents on the branch shown, which Chat Controls lists and a reply on it reads (#160). */
	const chatFiles = useMemo(() => pathFiles(messagesList(history, history.currentId)), [history]);
	const chatIdRef = useRef<string | null>(routeChatId);
	/** The chat this hook created and then moved the URL to: its route change must not reload it. */
	const adoptedRef = useRef<string | null>(null);
	/**
	 * Completion requests of the open chat not yet answered, each with its own
	 * stop flag. Stop pressed before the backend created a request's tasks
	 * cancels them as soon as that request learns of them, in a saved chat as
	 * in a new one (#151). One flag per request, so a later send cannot clear
	 * a stop meant for an earlier one (#516).
	 */
	const inFlightRef = useRef(new Set<ChatRequest>());
	const latest = useRef({
		params,
		chatFiles,
		settings,
		models,
		selectedModels,
		temporary,
		toggles,
		toolIds,
		folderId,
		queue
	});
	latest.current = {
		params,
		chatFiles,
		settings,
		models,
		selectedModels,
		temporary,
		toggles,
		toolIds,
		folderId,
		queue
	};

	const setHistory = useCallback((h: History | ((h: History) => History)) => {
		historyRef.current = typeof h === 'function' ? h(historyRef.current) : h;
		setHistoryState(historyRef.current);
	}, []);

	/** `{{USER_LOCATION}}` for the next request, when the user allowed it (Chat.svelte's getAndUpdateUserLocation). */
	const userLocation = useCallback(async (): Promise<string | undefined> => {
		if (!latest.current.settings?.userLocation) return undefined;
		return ((await getAndUpdateUserLocation(token).catch(() => null)) as string | null) ?? undefined;
	}, [token]);

	const refreshList = useCallback(() => queryClient.invalidateQueries({ queryKey: CHAT_LIST_KEY }), [queryClient]);

	/** The chat being compacted (`/compact`), which may not be the one on screen by the time it is done. */
	const [compactingId, setCompactingId] = useState<string | null>(null);
	const compactingRef = useRef<string | null>(null);
	/** Settles when that ends. */
	const compactedRef = useRef<Promise<void>>(Promise.resolve());
	const waitingRef = useRef(false);
	/** A message is being deleted: the next queued prompt waits, or it could go under that message. */
	const [deleting, setDeleting] = useState(false);

	/**
	 * Waits until the open chat is compacted, for what changes its messages or
	 * asks for a reply: the chat is loaded again then, which would undo it.
	 * False, having said so, when it cannot go ahead: another chat was opened,
	 * or something else waits already (a second click on Regenerate). Edits in
	 * place (`edit`) may all wait together.
	 */
	const afterCompaction = useCallback(async (edit = false) => {
		const id = chatIdRef.current;
		if (compactingRef.current !== id) return true;
		if (!edit && waitingRef.current) {
			toast.info('Another change already waits for the chat to be compacted. This one was not made.');
			return false;
		}
		toast.info('This goes ahead once the chat is compacted.');
		if (!edit) waitingRef.current = true;
		await compactedRef.current;
		if (!edit) waitingRef.current = false;
		if (chatIdRef.current === id) return true;
		toast.error('The chat changed before the change could be made.');
		return false;
	}, []);

	/**
	 * Loads a saved chat into the page; false when it could not be, or another
	 * was opened meanwhile. `again`: the chat already shown, which stays on
	 * screen meanwhile (an open editor keeps its text), and when that fails.
	 */
	const loadChat = useCallback(
		async (id: string, again = false) => {
			if (!again) {
				setLoading(true);
				setMissing(null);
			}
			let failure: unknown = null;
			const record = (await getChatById(token, id).catch((e) => {
				failure = e ?? new Error('Request failed');
				return null;
			})) as ChatRecord | null;
			if (chatIdRef.current !== id) return false;
			if (!record?.chat) {
				if (again) return false;
				// A queue given back to this chat cannot go anywhere now: drop it, saying
				// so, before `loading` ends and would let it into the chat still shown (#218).
				leftQueues.current.delete(id);
				if (queueRef.current.length) toast.error('The chat could not be opened; its queued prompts were dropped.');
				setQueue([]);
				setLoading(false);
				setMissing({ kind: failure === null || isNotFound(failure) ? 'not-found' : 'failed', error: failure });
				return false;
			}
			const content = record.chat;
			let h = normalizeHistory(content.history, content.messages, record.current_message_id);
			// null when the task list could not be read: whether anything is running is unknown.
			const listed = ((await getTaskIdsByChatId(token, id).catch(() => null))?.task_ids ?? null) as string[] | null;
			const pending = listed ?? [];
			// Checked after every await: a slower load of the chat the user just
			// left must not overwrite the one now open (and later be saved into it).
			if (chatIdRef.current !== id) return false;
			const current = h.currentId ? h.messages[h.currentId] : null;
			const complete = current?.role === 'assistant' && current.done;
			if (pending.length && !complete) setTaskIds(pending);
			else {
				setTaskIds(null);
				// Only with no task running is every unfinished reply really
				// finished; a multi-model sibling may outlive the current reply.
				if (listed && !listed.length) h = finishReplies(h);
				else if (current?.role === 'assistant' && !current.done) h = updateMessage(h, current.id, { done: true });
			}
			setChat(record);
			setPlan(parsePlan(record.tasks));
			setTitle(content.title ?? record.title ?? '');
			const p = { ...(content.params ?? {}) };
			delete p.note_id;
			setParams(p);
			setHistory(h);
			setLoading(false);
			return true;
		},
		[token, setHistory]
	);

	// Opening, leaving, or finishing a reply in a saved chat marks it read (Chat.svelte's updateLastReadAt).
	const markRead = useCallback(
		(id: string | null) => {
			if (!id || isTemporaryChatId(id)) return;
			socket?.emit('events:chat', { chat_id: id, data: { type: 'last_read_at' } });
			patchCachedChat(queryClient, id, (c) => ({ ...c, last_read_at: Math.floor(Date.now() / 1000) + 1 }));
		},
		[socket, queryClient]
	);
	useEffect(() => {
		if (!routeChatId) return;
		markRead(routeChatId);
		return () => markRead(routeChatId);
	}, [routeChatId, markRead]);

	// The route decides which chat is open; a chat created here keeps its state across its own URL change.
	useEffect(() => {
		if (routeChatId && routeChatId === adoptedRef.current) return;
		adoptedRef.current = null;
		// The chat left keeps its queue; the one opened gets its own back (#218).
		const left = chatIdRef.current;
		// Not a temporary chat's: it is never opened again.
		if (left && !isTemporaryChatId(left) && queueRef.current.length) leftQueues.current.set(left, queueRef.current);
		const kept = routeChatId ? leftQueues.current.get(routeChatId) : undefined;
		if (routeChatId) leftQueues.current.delete(routeChatId);
		chatIdRef.current = routeChatId;
		// A stop in the chat opened now must not cancel the one left (#151).
		inFlightRef.current = new Set();
		setQueue(kept ?? []);
		setDialog(null);
		setTaskIds(null);
		setPlan([]);
		setMissing(null);
		if (routeChatId) void loadChat(routeChatId);
		else {
			setChat(null);
			setTitle('');
			setParams({});
			setHistory(emptyHistory());
			setLoading(false);
		}
	}, [routeChatId, loadChat, setHistory, setDialog]);

	const handleEffects = useCallback(
		(effects: ChatEffect[], reply?: (v: unknown) => void) => {
			for (const e of effects) {
				switch (e.kind) {
					case 'done':
						if (latest.current.settings?.responseAutoCopy) void copyToClipboard(e.content);
						if (chatIdRef.current && !isTemporaryChatId(chatIdRef.current)) {
							void refreshList();
							// A code call in the reply may have hit the workspace limit: the deletion dialog asks again.
							void queryClient.invalidateQueries({ queryKey: PENDING_WORKSPACE_IDS_KEY });
						}
						break;
					case 'error':
						toast.error(e.text);
						break;
					case 'plan':
						setPlan(e.plan);
						break;
					case 'subagents':
						// The Agents section's list (useSubagents) is the query this patches and refetches.
						if (chatIdRef.current) applySubagentEvent(queryClient, chatIdRef.current, e.change);
						break;
					case 'title':
						setTitle(e.title);
						void refreshList();
						break;
					case 'tags':
						if (chatIdRef.current) {
							const id = chatIdRef.current;
							void getChatById(token, id).then((r) => r && chatIdRef.current === id && setChat(r));
						}
						break;
					case 'reload':
						if (chatIdRef.current) void loadChat(chatIdRef.current);
						break;
					case 'inactive': {
						setTaskIds(null);
						const id = chatIdRef.current;
						// No task left, yet a reply of this turn still reads as being
						// written: its done event was missed (a dropped socket, a backend
						// reload). The stored chat has its real end (#214). Not while a
						// request of ours is unanswered: its reply is not stored yet.
						if (
							id &&
							!isTemporaryChatId(id) &&
							!inFlightRef.current.size &&
							hasPendingAssistantLeaf(historyRef.current, e.messageId)
						)
							void loadChat(id);
						markRead(id);
						break;
					}
					case 'cancelled':
						// A reply a later send replaced was cancelled (a stop that
						// landed before its task existed): the tasks shown are
						// that later send's, still running (#516).
						if (e.current) setTaskIds(null);
						break;
					case 'notification':
						(
							({ success: toast.success, error: toast.error, warning: toast.warning }) as Record<
								string,
								(m: string) => void
							>
						)[e.level]?.(e.content) ?? toast.info(e.content);
						break;
					case 'dialog': {
						const next: ServerDialog = { type: e.type, data: e.data, reply: (v) => reply?.(v) };
						// One dialog at a time: a newer one dismisses the one still open,
						// answering it as a cancel so its server-side call isn't left
						// waiting for its own timeout.
						const prev = dialogRef.current;
						if (prev) prev.reply(prev.type === 'ask_user' ? { status: 'cancelled', answers: {} } : false);
						dialogRef.current = next;
						setDialog(next);
						break;
					}
				}
			}
		},
		[token, queryClient, loadChat, refreshList, markRead, setDialog]
	);

	useEffect(() => {
		if (!socket) return;
		const handler = (event: ChatEvent, reply?: (v: unknown) => void) => {
			const current = chatIdRef.current;
			// A chat started here has no id until the POST returns; its events are recognised by message id.
			const ours =
				event.chat_id === current ||
				(!current && Boolean(event.message_id && historyRef.current.messages[event.message_id]));
			if (!ours) return;
			const { history: next, effects } = applyChatEvent(historyRef.current, event);
			if (next !== historyRef.current) setHistory(next);
			handleEffects(effects, reply);
		};
		socket.on('events', handler);
		return () => {
			socket.off('events', handler);
		};
	}, [socket, setHistory, handleEffects]);

	// Events sent while the socket was down are lost. On reconnect, a reply
	// still being written whose chat has no task left missed its end, so the
	// stored chat is loaded again (#214), as Chat.svelte's handleSocketConnect did.
	useEffect(() => {
		if (!socket) return;
		const idle = () => !inFlightRef.current.size;
		const onConnect = async () => {
			const id = chatIdRef.current;
			if (!id || isTemporaryChatId(id) || !idle() || !hasPendingAssistantLeaf(historyRef.current)) return;
			const res = await getTaskIdsByChatId(token, id).catch(() => null);
			// Checked again after the wait: a send made meanwhile has no task yet.
			if (res && !(res.task_ids ?? []).length && chatIdRef.current === id && idle()) void loadChat(id);
		};
		socket.on('connect', onConnect);
		// Already connected when this listener attached (a chat page opened
		// after the socket's first connect): check once now.
		if (socket.connected) void onConnect();
		return () => {
			socket.off('connect', onConnect);
		};
	}, [socket, token, loadChat]);

	/**
	 * Registers a completion request, so Stop marks it from now on, while its
	 * body is still being built as well as while its POST is out. Then waits
	 * for any request of this chat that was stopped before it learned its
	 * tasks: that one cancels them by chat id, which would also take this
	 * request's reply if it were already running (#516).
	 */
	const beginRequest = useCallback(async (): Promise<ChatRequest | null> => {
		let settle = () => {};
		const settled = new Promise<void>((resolve) => (settle = resolve));
		const req: ChatRequest = { stopped: false, posted: false, settled, settle };
		const requests = inFlightRef.current;
		// Only one that posted can have tasks to cancel; one stopped while its
		// body was built never posts, so it is not waited for.
		const earlier = [...requests].filter((r) => r.stopped && r.posted);
		requests.add(req);
		await Promise.all(earlier.map((r) => r.settled));
		// Another chat opened while this one waited: the history and chat id
		// to send with are gone, so nothing is sent. (A chat left and opened
		// again within that wait starts a new set, so the order is not kept
		// across that round trip; the window is one unanswered POST.)
		if (inFlightRef.current !== requests) {
			requests.delete(req);
			settle();
			toast.error('The chat changed before the message could be sent.');
			return null;
		}
		return req;
	}, []);

	/**
	 * Whether the chat a request was made in is still the one open: opening
	 * another starts a new set of requests. A reply whose POST answers after
	 * that must not put its tasks, or its failure, into the chat open now (#515).
	 * Leaving a chat and coming back also starts a new set, so a reply's POST
	 * that answers after that drops its task ids and failure marks too. Stop
	 * goes by the chat's id there, so the ids are not needed; the error toast
	 * still shows.
	 */
	const stillOpen = useCallback((req: ChatRequest) => inFlightRef.current.has(req), []);

	const endRequest = useCallback((req: ChatRequest) => {
		inFlightRef.current.delete(req);
		req.settle();
	}, []);

	/**
	 * Cancels the tasks of a request stopped before it learned them. By chat
	 * id where there is one: the chat's owner may stop those, while stopping
	 * a task by its own id is for admins only.
	 */
	const cancelStopped = useCallback(
		async (chatId: string | null | undefined, ids: string[]) => {
			if (chatId) await stopTasksByChatId(token, chatId).catch((e) => toast.error(`${e}`));
			else for (const t of ids) await stopTask(token, t).catch((e) => toast.error(`${e}`));
		},
		[token]
	);

	/** Asks for a reply (or one per selected model) to the user message `parentId`. */
	const requestReply = useCallback(
		async (
			parentId: string,
			opts: {
				modelId?: string;
				/** The models to answer, when not the ones selected now (a queued prompt, #218). */
				models?: string[];
				modelIdx?: number;
				regenerationPrompt?: string | null;
				messages?: Message[] | null;
			} = {}
		) => {
			const l = latest.current;
			const ids = opts.modelId ? [opts.modelId] : (opts.models ?? l.selectedModels);
			const chosen = ids.map((id) => l.models.find((m) => m.id === id)).filter((m): m is ChatModel => Boolean(m));
			if (!chosen.length) {
				toast.error('Model not selected');
				return;
			}
			if (!opts.modelId) setHistory((h) => updateMessage(h, parentId, { models: ids }));
			const { history: h, targets } = addResponses(historyRef.current, parentId, chosen, opts.modelIdx);
			setHistory(h);

			const primary = targets[0];
			// A request that fails fails every column it was for, not only the first,
			// or the others stay `done: false` and the input stays generating (#216).
			const failAll = (error: unknown) =>
				setHistory((cur) =>
					targets.reduce((next, t) => updateMessage(next, t.message_id, (m) => failMessage(m, error)), cur)
				);
			const req = await beginRequest();
			if (!req) return;
			// Read after the wait: a new chat's earlier request may have created the chat meanwhile.
			let chatId = chatIdRef.current;
			if (!chatId && l.temporary) chatId = chatIdRef.current = temporaryChatId(socket?.id);
			const usage = setInterval(
				() => socket?.emit('usage', { action: 'chat', model: primary.model_id, chat_id: chatId ?? '' }),
				1000
			);
			try {
				const body = completionBody({
					history: historyRef.current,
					responseId: primary.message_id,
					targets,
					model: chosen[0],
					chatId,
					temporary: l.temporary || isTemporaryChatId(chatId),
					sessionId: socket?.id,
					folderId: l.folderId,
					params: l.params,
					settings: l.settings,
					features: requestFeatures(l.toggles, user, config, l.settings),
					toolIds: l.toolIds,
					variables: promptVariables(user, await userLocation()),
					regenerationPrompt: opts.regenerationPrompt,
					messages: opts.messages
				});
				// Stopped while the body was built (it awaits the user's location): never sent.
				if (req.stopped) return;
				req.posted = true;
				const res = await generateOpenAIChatCompletion(token, body, `${WEBUI_BASE_URL}/api`).catch((error) => {
					toast.error(errorText(error) || 'Uh-oh! There was an issue with the response.');
					if (stillOpen(req)) failAll(error);
					return null;
				});
				if (!res) return;
				if (res.error) {
					toast.error(errorText(res.error));
					if (stillOpen(req)) failAll(res.error);
					return;
				}
				const ids: string[] = res.task_ids ?? (res.task_id ? [res.task_id] : []);
				if (req.stopped) await cancelStopped(res.chat_id ?? chatId, ids);
				else if (stillOpen(req)) setTaskIds(ids.length ? ids : null);
				// This request created the chat: list it and save its params and the Tools
				// switches it was sent with (chatSwitches.ts) even when the user has gone
				// elsewhere, but open it only if they are still in it.
				if (res.chat_id && !chatId && !l.temporary) {
					void refreshList();
					void updateChatById(token, res.chat_id, {
						...(Object.keys(l.params).length ? { params: l.params } : {}),
						...switchesRecord(l.toggles, l.toolIds)
					}).catch((e) => toastFailure('The new chat’s settings could not be saved', e));
					if (!chatIdRef.current && stillOpen(req)) {
						chatIdRef.current = adoptedRef.current = res.chat_id;
						const canvas = new URLSearchParams(searchRef.current).get('canvas');
						navigate(
							{ pathname: `/c/${res.chat_id}`, search: canvas ? `?${new URLSearchParams({ canvas })}` : '' },
							{ replace: true }
						);
					}
				}
			} finally {
				clearInterval(usage);
				endRequest(req);
			}
		},
		[
			socket,
			token,
			user,
			config,
			navigate,
			refreshList,
			setHistory,
			userLocation,
			beginRequest,
			endRequest,
			stillOpen,
			cancelStopped
		]
	);

	const send = useCallback(
		/** `queued`: the prompt waited behind a reply, so goes even if that reply failed (#213). */
		async (prompt: string, files: ChatFile[] = [], modelId?: string, queued = false, models?: string[]) => {
			const h = historyRef.current;
			const current = h.currentId ? h.messages[h.currentId] : null;
			if (!queued && current?.error && !current.content) {
				toast.error('Oops! There was an error in the previous response.');
				return;
			}
			const { history: next, id } = addUserMessage(h, h.currentId, {
				content: prompt,
				files,
				models: modelId ? [modelId] : (models ?? latest.current.selectedModels)
			});
			setHistory(next);
			await requestReply(id, modelId ? { modelId } : { models });
		},
		[requestReply, setHistory]
	);

	const stop = useCallback(async () => {
		const id = chatIdRef.current;
		// A request whose POST hasn't answered has no task to cancel yet, in a
		// saved chat as in a new one: it cancels its tasks once it learns them.
		for (const req of inFlightRef.current) req.stopped = true;
		if (id) await stopTasksByChatId(token, id).catch((e) => toast.error(`${e}`));
		else if (taskIds?.length) for (const t of taskIds) await stopTask(token, t).catch((e) => toast.error(`${e}`));
		setTaskIds(null);
		// A reply still being written is marked stopped (S3-D4); the server saves the mark with what it streamed.
		setHistory((h) => {
			const m = h.currentId ? h.messages[h.currentId] : null;
			return m?.parentId ? stopReplies(h, m.parentId) : h;
		});
	}, [token, taskIds, setHistory]);

	/**
	 * Compacts the open chat now (`/compact`): the server summarizes all but its
	 * last question and answer. The chat is then loaded again, so that a later
	 * save here does not put back the messages without their summary.
	 */
	const compact = useCallback(async () => {
		const id = chatIdRef.current;
		if (compactingRef.current)
			return void toast.info(
				compactingRef.current === id
					? 'This chat is already being compacted.'
					: 'Another chat is being compacted. Try again when it is done.'
			);
		if (isGenerating(historyRef.current)) return void toast.error('Wait for the reply to finish, then compact.');
		if (id && isTemporaryChatId(id))
			return void toast.error('A temporary chat is not saved, so it cannot be compacted.');
		if (!id) return void toast.info('There is nothing to compact yet.');
		const before = latestContext(historyRef.current);
		compactingRef.current = id;
		setCompactingId(id);
		let done = () => {};
		compactedRef.current = new Promise<void>((resolve) => {
			done = resolve;
		});
		try {
			const res = await compactChatById(token, id, latest.current.selectedModels[0] || null);
			if (!res?.compacted) {
				if (res?.reason === 'disabled')
					toast.error('Context compaction is off. Turn it on in Admin > Settings > Tasks & prompts.');
				else toast.info('There is nothing to compact yet.');
				return;
			}
			if (chatIdRef.current === id && !(await loadChat(id, true)) && chatIdRef.current === id)
				return void toast.error('The chat was compacted but could not be loaded again. Reload the page.');
			const after = parseContextReading(res.context);
			toast.success(
				before && after && after.used < before.used
					? `Chat compacted: about ${tokensText(after.used)}, down from ${tokensText(before.used)}`
					: 'Chat compacted'
			);
		} catch (error) {
			toastFailure('The chat could not be compacted', error);
		} finally {
			compactingRef.current = null;
			setCompactingId(null);
			done();
		}
	}, [token, loadChat]);

	/** The input's submit: validated, then sent now or queued behind the reply being written. */
	const submit = useCallback(
		/** `modelId`: a model picked with `@` answers just this message. */
		(prompt: string, files: ChatFile[] = [], modelId?: string) => {
			const l = latest.current;
			if (!prompt.trim() && !files.length) {
				toast.error('Please enter a prompt');
				return false;
			}
			if (!modelId && (!l.selectedModels.length || l.selectedModels.includes(''))) {
				toast.error('Model not selected');
				return false;
			}
			const maxCount = uploadCountLimit(config as { file?: { max_count?: number | null } } | null);
			if (maxCount !== null && files.length + l.chatFiles.length > maxCount) {
				toast.error(`You can only chat with a maximum of ${maxCount} file(s) at a time.`);
				return false;
			}
			// While the chat is compacted a message waits: its request then holds the summary.
			if (compactingRef.current !== null && compactingRef.current === chatIdRef.current) {
				setQueue((q) => [...q, { id: uuid(), prompt, files, modelId, models: l.selectedModels }]);
				return true;
			}
			if (isGenerating(historyRef.current)) {
				if (l.settings?.enableMessageQueue ?? true) {
					setQueue((q) => [...q, { id: uuid(), prompt, files, modelId, models: l.selectedModels }]);
					return true;
				}
				// Queue off: interrupt the reply being written, as the setting
				// says, rather than stream a second reply beside it (#212).
				const chatId = chatIdRef.current;
				void stop().then(() => {
					// Another chat opened while stopping: this prompt was for the old one.
					if (chatIdRef.current === chatId) void send(prompt, files, modelId);
					else toast.error('The chat changed before the message could be sent.');
				});
				return true;
			}
			void send(prompt, files, modelId);
			return true;
		},
		[config, send, stop]
	);

	// When the reply finishes, the next queued prompt goes.
	const generating = isGenerating(history);
	// A new chat has no id, and is not the one being compacted when none is.
	const compacting = compactingId !== null && compactingId === chatIdRef.current;
	useEffect(() => {
		// Not before the chat has loaded: a queue given back on returning to a
		// chat would otherwise go into the history still shown (#218).
		if (generating || loading || compacting || deleting || !queue.length) return;
		const [next, ...rest] = queue;
		setQueue(rest);
		// Already taken off the queue, so it must not be refused for the reply
		// it waited on failing; the prompt and its files were lost (#213).
		void send(next.prompt, next.files, next.modelId, true, next.models);
	}, [generating, loading, compacting, deleting, queue, send]);

	const regenerate = useCallback(
		async (message: Message, suggestionPrompt?: string) => {
			if (compactingRef.current && !(await afterCompaction())) return;
			const userMessage = message.parentId ? historyRef.current.messages[message.parentId] : null;
			if (!userMessage) {
				toast.error('Parent message not found');
				return;
			}
			const multi = (userMessage.models ?? latest.current.selectedModels).length > 1;
			await requestReply(userMessage.id, {
				...(suggestionPrompt
					? { messages: messagesList(historyRef.current, message.id), regenerationPrompt: suggestionPrompt }
					: {}),
				...(multi ? { modelId: message.model, modelIdx: message.modelIdx } : {})
			});
		},
		[requestReply, afterCompaction]
	);

	/** Saves the history (edits, deletions, branch changes) for a saved chat. */
	const save = useCallback(
		async (h: History = historyRef.current) => {
			const id = chatIdRef.current;
			if (!id || isTemporaryChatId(id)) return;
			const res = await updateChatById(token, id, {
				models: latest.current.selectedModels,
				history: h,
				messages: messagesList(h, h.currentId),
				params: latest.current.params,
				// The branch being saved, not the one rendered last: a branch switch saves before it renders.
				files: pathFiles(messagesList(h, h.currentId))
			}).catch((e) => {
				toast.error(`${e}`);
				return null;
			});
			if (res) setChat(res as ChatRecord);
		},
		[token]
	);

	/** Continues a finished reply from where it stopped (the server appends to it). */
	const continueReply = useCallback(
		async (message: Message) => {
			if (compactingRef.current && !(await afterCompaction())) return;
			const l = latest.current;
			const model = l.models.find((m) => m.id === (message.selectedModelId ?? message.model));
			if (!model) {
				toast.error('Model not found');
				return;
			}
			// Continued, it no longer ends where it was stopped or cut off (S3-D4); the server clears its copy too.
			setHistory((h) => updateMessage(h, message.id, { done: false, stopped: undefined, finish_reason: undefined }));
			const req = await beginRequest();
			if (!req) return;
			const chatId = chatIdRef.current;
			try {
				const body = completionBody({
					history: historyRef.current,
					responseId: message.id,
					model,
					chatId,
					temporary: isTemporaryChatId(chatId),
					sessionId: socket?.id,
					folderId: l.folderId,
					params: l.params,
					settings: l.settings,
					features: requestFeatures(l.toggles, user, config, l.settings),
					toolIds: l.toolIds,
					variables: promptVariables(user, await userLocation()),
					continueResponse: true
				});
				if (req.stopped) return;
				req.posted = true;
				const res = await generateOpenAIChatCompletion(token, body, `${WEBUI_BASE_URL}/api`).catch((error) => {
					toast.error(errorText(error));
					if (stillOpen(req)) setHistory((cur) => updateMessage(cur, message.id, (m) => failMessage(m, error)));
					return null;
				});
				if (res?.error) {
					toast.error(errorText(res.error));
					if (stillOpen(req)) setHistory((cur) => updateMessage(cur, message.id, (m) => failMessage(m, res.error)));
					return;
				}
				const ids: string[] = res?.task_ids ?? (res?.task_id ? [res.task_id] : []);
				if (req.stopped) await cancelStopped(chatId, ids);
				else if (ids.length && stillOpen(req)) setTaskIds(ids);
			} finally {
				endRequest(req);
			}
		},
		[
			socket,
			token,
			user,
			config,
			setHistory,
			userLocation,
			beginRequest,
			endRequest,
			stillOpen,
			cancelStopped,
			afterCompaction
		]
	);

	/**
	 * Edits a prompt and sends it again as a new branch (`resend`), or edits a
	 * message in place. `onStart` runs once it goes ahead, which closes the editor.
	 */
	const editMessage = useCallback(
		async (message: Message, content: string, mode: 'save' | 'resend' | 'copy', onStart?: () => void) => {
			if (compactingRef.current && !(await afterCompaction(mode !== 'resend'))) return;
			onStart?.();
			const h = historyRef.current;
			if (mode === 'resend') {
				const { history: next, id } = addUserMessage(h, message.parentId, {
					content,
					files: message.files,
					models: latest.current.selectedModels
				});
				setHistory(next);
				await requestReply(id);
				return;
			}
			const next = mode === 'copy' ? saveReplyAsCopy(h, message.id, content) : editContent(h, message.id, content);
			setHistory(next);
			await save(next);
		},
		[requestReply, save, setHistory, afterCompaction]
	);

	/** Deletes a message (and its replies): on the server for a saved chat, which answers with the new history. */
	const removeMessage = useCallback(
		async (message: Message) => {
			setDeleting(true);
			try {
				if (compactingRef.current && !(await afterCompaction())) return;
				const id = chatIdRef.current;
				if (id && !isTemporaryChatId(id)) {
					const res = (await deleteChatMessageById(token, id, message.id).catch((e) => {
						toast.error(`${e}`);
						return null;
					})) as { chat?: { history?: History } } | null;
					// The server's copy still has replies this load finished; with
					// nothing generating, finish them again (#150). Not if another
					// chat opened meanwhile: its view would take this one's history.
					if (res?.chat?.history && chatIdRef.current === id) {
						const h = normalizeHistory(res.chat.history);
						setHistory(taskIds ? h : finishReplies(h));
					}
					void refreshList();
				} else setHistory((h) => deleteMessage(h, message.id));
			} finally {
				setDeleting(false);
			}
		},
		[token, refreshList, setHistory, taskIds, afterCompaction]
	);

	/**
	 * Runs one of the reply's model Action functions (Chat.svelte's
	 * chatActionHandler): the server gets the conversation up to the reply,
	 * and any messages it sends back replace theirs, keeping the old text as
	 * `originalContent`; a saved chat is then saved. What the action streams
	 * meanwhile arrives as ordinary socket events.
	 */
	const runAction = useCallback(
		async (actionId: string, message: Message) => {
			if (compactingRef.current && !(await afterCompaction())) return;
			const chatId = chatIdRef.current;
			const list = messagesList(historyRef.current, message.id);
			const res = (await chatAction(token, actionId, {
				model: message.model ?? '',
				messages: list.map((m) => ({
					id: m.id,
					role: m.role,
					content: getOutputText(m.output) || m.content,
					info: m.info,
					timestamp: m.timestamp,
					...(m.sources ? { sources: m.sources } : {})
				})),
				model_item: latest.current.models.find((m) => m.id === message.model),
				chat_id: chatId,
				session_id: socket?.id,
				id: message.id
			}).catch((e) => {
				toast.error(`${e}`);
				return null;
			})) as { messages?: Partial<Message>[] } | null;
			// Another chat opened meanwhile: its history must not take these
			// messages, nor be saved into this one's record (#215).
			if (!res?.messages?.length || chatIdRef.current !== chatId) return;
			let h = historyRef.current;
			for (const m of res.messages) {
				const cur = m.id ? h.messages[m.id] : undefined;
				if (cur) h = updateMessage(h, cur.id, rewrittenMessage(cur, m));
			}
			setHistory(h);
			await save(h);
		},
		[token, socket, save, setHistory, afterCompaction]
	);

	// Replies whose rating is being saved or removed (ACT-5): a second call before the first
	// answers would create a second feedback row, or lose an un-rate made before the row exists.
	const ratingRef = useRef(new Set<string>());
	const [ratingIds, setRatingIds] = useState<ReadonlySet<string>>(() => new Set());
	const beginRating = useCallback((messageId: string) => {
		if (ratingRef.current.has(messageId)) return false;
		ratingRef.current.add(messageId);
		setRatingIds(new Set(ratingRef.current));
		return true;
	}, []);
	const endRating = useCallback((messageId: string) => {
		if (!ratingRef.current.delete(messageId)) return;
		setRatingIds(new Set(ratingRef.current));
	}, []);

	/**
	 * Rates a reply, or adds details to its rating, and records it as feedback
	 * (creating it the first time). After a first thumbs up or down with no
	 * tags yet, asks the model for tags, as the Svelte app does. Ignored while
	 * the reply's rating is already being saved or removed.
	 */
	const rate = useCallback(
		async (message: Message, rating: number | null, details: FeedbackDetails | null = null) => {
			const id = chatIdRef.current;
			if (!id || isTemporaryChatId(id)) return;
			if (!beginRating(message.id)) return;
			try {
				// This chat's history as it is now: the awaits below may end in another chat.
				const history = historyRef.current;
				const annotation = annotate(message, rating, details);
				const chatRecord = await getChatById(token, id).catch((e) => {
					toast.error(`${e}`);
					return null;
				});
				if (!chatRecord) return;
				const baseModelOf = (mid: string) => {
					const m = latest.current.models.find((x) => x.id === mid);
					return m ? (m.info?.base_model_id ?? null) : undefined;
				};
				const item = feedbackItem({
					history,
					message,
					annotation,
					chatId: id,
					chat: chatRecord,
					baseModelOf
				});
				const feedbackId = message.feedbackId as string | undefined;
				const res = (await (feedbackId
					? updateFeedbackById(token, feedbackId, item)
					: createNewFeedback(token, item)
				).catch((e) => {
					toast.error(`${e}`);
					return null;
				})) as { id?: string } | null;
				const patch = { annotation, ...(res?.id && !feedbackId ? { feedbackId: res.id } : {}) };
				// Another chat opened meanwhile: record the rating in this chat's
				// stored copy, not in the chat now open (#215).
				if (chatIdRef.current !== id) {
					const stored = chatRecord.chat?.history as History | undefined;
					if (stored?.messages?.[message.id]) {
						const h = updateMessage(stored, message.id, patch);
						await updateChatById(token, id, {
							...chatRecord.chat,
							history: h,
							messages: messagesList(h, h.currentId)
						}).catch((e) => toast.error(`${e}`));
					}
					return;
				}
				const next = updateMessage(historyRef.current, message.id, patch);
				setHistory(next);
				await save(next);
				// Saved: the thumbs answer again while the model is asked for tags.
				endRating(message.id);
				if (!details && !(annotation as { tags?: string[] }).tags && message.content) {
					const tags = (await generateTags(
						token,
						message.model ?? '',
						messagesList(next, message.id) as never,
						id
					).catch(() => null)) as string[] | null;
					const fid = (next.messages[message.id].feedbackId as string | undefined) ?? res?.id;
					// The rating was removed while the model was asked (S3-D2b): its row is gone, so are its tags.
					const removed = chatIdRef.current === id && historyRef.current.messages[message.id]?.feedbackId !== fid;
					if (tags?.length && fid && !removed) {
						if (chatIdRef.current === id) {
							const tagged = updateMessage(historyRef.current, message.id, (m) => ({
								annotation: { ...(m.annotation ?? {}), tags }
							}));
							setHistory(tagged);
							void save(tagged);
						}
						void updateFeedbackById(token, fid, { ...item, data: { ...item.data, tags } }).catch(() => {});
					}
				}
			} finally {
				endRating(message.id);
			}
		},
		[token, save, setHistory, beginRating, endRating]
	);

	/**
	 * Removes a reply's rating (S3-D2b): deletes its feedback entry, then the
	 * rating, note and tags it carried. An entry already gone (deleted from
	 * Admin > Evaluations) counts as removed; any other failure leaves the
	 * rating as it is and says why.
	 */
	const unrate = useCallback(
		async (message: Message) => {
			const id = chatIdRef.current;
			if (!id || isTemporaryChatId(id)) return;
			if (!beginRating(message.id)) return;
			try {
				const feedbackId = message.feedbackId as string | undefined;
				if (feedbackId) {
					const deleted = await deleteFeedbackById(token, feedbackId).then(
						() => true,
						(e) => {
							if (isNotFound(e)) return true;
							toast.error(`${e}`);
							return false;
						}
					);
					if (!deleted) return;
				}
				const unrated = (m: Message): Partial<Message> => {
					const rest = Object.fromEntries(
						Object.entries(m.annotation ?? {}).filter(
							([k]) => !['rating', 'comment', 'reason', 'details', 'tags'].includes(k)
						)
					);
					return { annotation: Object.keys(rest).length ? rest : undefined, feedbackId: undefined };
				};
				// Another chat opened meanwhile: change this chat's stored copy, not the chat now open (#215).
				if (chatIdRef.current !== id) {
					const chatRecord = await getChatById(token, id).catch((e) => {
						toast.error(`${e}`);
						return null;
					});
					const stored = chatRecord?.chat?.history as History | undefined;
					if (stored?.messages?.[message.id]) {
						const h = updateMessage(stored, message.id, unrated);
						await updateChatById(token, id, {
							...chatRecord?.chat,
							history: h,
							messages: messagesList(h, h.currentId)
						}).catch((e) => toast.error(`${e}`));
					}
					return;
				}
				const next = updateMessage(historyRef.current, message.id, unrated);
				setHistory(next);
				await save(next);
			} finally {
				endRating(message.id);
			}
		},
		[token, save, setHistory, beginRating, endRating]
	);

	return {
		continueReply,
		editMessage,
		removeMessage,
		rate,
		unrate,
		/** Replies whose rating is being saved or removed: their thumbs wait (ACT-5). */
		ratingIds,
		runAction,
		chatId: chatIdRef.current,
		/** The id the server gave a chat started on this page (its URL change is not a new chat). */
		adoptedChatId: adoptedRef.current,
		chat,
		setChat,
		title,
		history,
		setHistory,
		params,
		setParams,
		chatFiles,
		loading,
		missing,
		generating,
		taskIds,
		plan,
		queue,
		removeQueued: (id: string) => setQueue((q) => q.filter((x) => x.id !== id)),
		dialog,
		closeDialog: () => setDialog(null),
		submit,
		compact,
		compacting,
		stop,
		regenerate,
		requestReply,
		save,
		reload: () => chatIdRef.current && loadChat(chatIdRef.current)
	};
}
