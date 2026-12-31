import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Search, SquarePen } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { ContextMeter } from '@/components/chat/ContextMeter';
import { PlanList } from '@/components/chat/PlanList';
import { overriddenCount } from '@/components/common/advancedParamDefs';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { toastFailure } from '@/components/common/failureToast';
import { Gone, isNotFound } from '@/components/common/Gone';
import { LoadFailed } from '@/components/common/LoadFailed';
import { SafeMarkdown } from '@/components/common/SafeMarkdown';
import { Spinner } from '@/components/common/Spinner';
import { ShellBarHeading, ShellBarPortal } from '@/components/layout/ShellBarSlot';
import { useLgUp, useMdUp } from '@/components/layout/SidePanel';
import { Button } from '@/components/ui/button';
import { canUseFeature } from '@/lib/access/features';
import { stopTasksByChatId } from '@/lib/apis';
import { getChatById, sendSubagentMessage, updateChatById } from '@/lib/apis/chats';
import { getFolderById } from '@/lib/apis/folders';
import { getNoteById } from '@/lib/apis/notes';
import { PENDING_WORKSPACE_IDS_KEY } from '@/lib/apis/sandbox';
import { getTools } from '@/lib/apis/tools';
import {
	canUploadFiles,
	canUploadWeb,
	defaultSwitches,
	featureButtons,
	modelDefaults,
	NO_SWITCHES,
	nearestStart,
	type Switches,
	warnModelsWithoutVision
} from '@/lib/chat/attachments';
import { codeRunner } from '@/lib/chat/codeRun';
import { latestContext } from '@/lib/chat/contextMeter';
import { draftKeyFor } from '@/lib/chat/drafts';
import { type ChatFile, type History, messagesList } from '@/lib/chat/history';
import { cssUrl } from '@/lib/chat/prefs';
import { isTemporaryChatId, needsWebSearchConfirm, newChatTemporary, webSearchConfirmText } from '@/lib/chat/request';
import { splitSkillTags } from '@/lib/chat/skillTags';
import { type Citation, citationIndex, citationsOf } from '@/lib/chat/sources';
import { subagentOf } from '@/lib/chat/subagents';
import { workspaceCanvasId, workspacePathOf } from '@/lib/chat/workspaceTree';
import { useUserSettings } from '@/lib/settings/userSettings';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore, useDocumentTitle } from '@/lib/stores/configStore';
import { useSettingsModalStore } from '@/lib/stores/settingsModalStore';
import { type ChatPanelPlace, useUIStore } from '@/lib/stores/uiStore';
import { cn } from '@/lib/utils';
import type { NoteChatState } from '@/routes/notes/noteChat';
import { ChatBanners } from './ChatBanners';
import { ChatControls } from './ChatControls';
import { ChatInput, type ChatInputHandle, type Prompt } from './ChatInput';
import { ChatMenu, UnsavedChatMenu } from './ChatMenu';
import { ChatMessages, type MessageHandlers } from './ChatMessages';
import { ChatGreeting, ChatSuggestions } from './ChatPlaceholder';
import { ChatSidebar, ChatSidebarButton } from './ChatSidebar';
import { ChatTitle, RenameChatDialog } from './ChatTitle';
import { CitationDialog } from './CitationDialog';
import { ComposerSheet } from './ComposerSheet';
import { CanvasContext } from './canvas/CanvasContext';
import { CanvasPanel } from './canvas/CanvasPanel';
import { useCanvas } from './canvas/useCanvas';
import { useCanvasAutoOpen } from './canvas/useCanvasAutoOpen';
import { savedSwitches, switchesRecord } from './chatSwitches';
import { DropOverlay, useFileDrag } from './DropOverlay';
import { EffortMenu } from './EffortMenu';
import { FolderHome } from './FolderHome';
import { AddMenu, type Toggles, useAttach } from './InputMenus';
import { JumpToLatest } from './JumpToLatest';
import { useMessageActions } from './MessageActions';
import { ModelSelector } from './ModelSelector';
import { openModelPicker } from './modelPickerStore';
import { ServerDialogs } from './ServerDialogs';
import { hideSubagentBanner, SubagentBanner, subagentBannerHidden } from './SubagentBanner';
import { TemporaryNotice, TemporaryToggle, useLeaveWarning } from './TemporaryNotice';
import { uploadCountLimit, useAttachments } from './useAttachments';
import { useChatPrefs } from './useChatPrefs';
import { useChatSession } from './useChatSession';
import { useHeldSend } from './useHeldSend';
import { useModelPick } from './useModelPick';
import { type ChatModel, useModels } from './useModels';
import { useOnChatSwitch } from './useOnChatSwitch';
import { useParamsAutosave } from './useParamsAutosave';
import { useSavedAskUser } from './useSavedAskUser';
import { useSubagents } from './useSubagents';
import { listedEntry, useWorkspaceFiles } from './useWorkspaceFiles';

/** Below md on a short screen the app bar's buttons float over the top of the page (AppShell, A11Y-5). */
const SHORT_PHONE_TOP = 'max-md:[@media(max-height:520px)]:pt-12';

type Folder = { id: string; name: string; data?: { model_ids?: string[]; system_prompt?: string } | null };

/**
 * Ports routes/(app)/+page.svelte, c/[id] and folders/[folderId], which all
 * render chat/Chat.svelte. One layout route serves the three paths, so a chat
 * started at `/` keeps what is on screen when the server gives it an id and
 * the URL becomes `/c/<id>`.
 */
export function ChatPage() {
	const { id = null, folderId = null } = useParams();
	const [search, setSearch] = useSearchParams();
	const location = useLocation();
	const token = useAuthStore((s) => s.token) ?? '';
	const user = useAuthStore((s) => s.user);
	const config = useConfigStore((s) => s.config);
	const { settings } = useUserSettings();
	const { models } = useModels();
	// As useModelPick decides it: a user who may not pick several gets a saved chat's first model.
	const multipleModels =
		user?.role === 'admin' ||
		((user?.permissions as { chat?: Record<string, boolean> } | undefined)?.chat?.multiple_models ?? true);

	const folder = useQuery({
		queryKey: ['folder', folderId],
		enabled: Boolean(folderId),
		retry: false,
		queryFn: async () => (await getFolderById(token, folderId!)) as Folder
	});

	const chatPerms = (user?.permissions as { chat?: Record<string, boolean> } | undefined)?.chat ?? {};
	const admin = user?.role === 'admin';
	const temporaryAllowed = admin || Boolean(chatPerms.temporary);
	const temporaryEnforced = !admin && Boolean(chatPerms.temporary_enforced);
	const prefs = useChatPrefs();
	const temporaryDefault = newChatTemporary({
		enforced: temporaryEnforced,
		allowed: temporaryAllowed,
		byDefault: prefs.temporaryByDefault
	});
	const [temporary, setTemporary] = useState(() => temporaryDefault || search.get('temporary-chat') === 'true');
	// Each new chat starts from the default (Chat.svelte's initNewChat), which
	// settings can change once they load. Declared before the ?temporary-chat
	// effect below, so that one still wins.
	useEffect(() => {
		if (!id) setTemporary(temporaryDefault);
	}, [id, temporaryDefault]);
	const [selectedModels, setSelectedModels] = useState<string[]>([]);
	const [toggles, setToggles] = useState<Toggles>({
		webSearch: search.get('web-search') === 'true',
		imageGeneration: search.get('image-generation') === 'true',
		codeInterpreter: search.get('code-interpreter') === 'true'
	});
	const [toolIds, setToolIds] = useState<string[]>(() =>
		(search.get('tools') ?? search.get('tool-ids') ?? '')
			.split(',')
			.map((t) => t.trim())
			.filter(Boolean)
	);
	const [atModel, setAtModel] = useState<ChatModel | null>(null);
	const tools = useQuery({
		queryKey: ['tools-for-chat'],
		enabled: Boolean(token),
		staleTime: 60_000,
		queryFn: async () => {
			// Only a list counts: an error body or a paged object must not reach `.map`.
			const res = await getTools(token).catch(() => null);
			return (Array.isArray(res) ? res : []) as { id: string; name: string; meta?: { description?: string } }[];
		}
	});
	const buttons = featureButtons(
		atModel ? [atModel.id] : selectedModels,
		models,
		user,
		(config?.features ?? {}) as Record<string, unknown>
	);

	const webSearchOn = toggles.webSearch && buttons.webSearch;
	const session = useChatSession({
		routeChatId: id,
		folderId,
		models,
		selectedModels,
		temporary: temporary && !id,
		toggles: {
			webSearch: webSearchOn,
			imageGeneration: toggles.imageGeneration && buttons.imageGeneration,
			codeInterpreter: toggles.codeInterpreter && buttons.codeInterpreter
		},
		toolIds
	});
	// The context meter shows the latest reading of the reply on screen (Phase 2 of docs/plans/chat-visibility.md).
	const contextReading = useMemo(() => latestContext(session.history), [session.history]);
	const attachments = useAttachments({ temporary: temporary && !id, selectedModels, models, chatId: session.chatId });
	// A reply paused on an ask_user call (native function calling) asks from the stored reply.
	const askUser = useSavedAskUser({
		history: session.history,
		chatId: session.chatId,
		token,
		onResolved: () => void session.reload()
	});
	const input = useRef<ChatInputHandle>(null);
	/** The chat sidebar (docs/plans/app-layout.md): open or not, and where, kept in the store for the Controls shortcut. */
	const chatPanel = useUIStore((s) => s.chatPanel);
	const openChatPanel = useUIStore((s) => s.openChatPanel);
	const closeChatPanel = useUIStore((s) => s.closeChatPanel);
	// The files are listed only once asked for in this chat: the first listing may start a stopped sandbox.
	const [filesAskedIn, setFilesAskedIn] = useState<string | null>(null);
	// The workspace file that was open in the canvas, focused once on the way back to Files.
	const [filesFocus, setFilesFocus] = useState<string | null>(null);
	const clearFilesFocus = useCallback(() => setFilesFocus(null), []);
	const agents = useSubagents(session.chatId);
	// A sub-agent's own chat says whose it is, and while it runs the message box writes to it.
	const subagent = id && session.chat?.id === id ? subagentOf(session.chat) : null;
	// Its note sits above the message box until it is closed, which holds in that chat for the browser session.
	const [hiddenBanner, setHiddenBanner] = useState<string | null>(null);
	const bannerHidden = Boolean(id) && (hiddenBanner === id || subagentBannerHidden(id ?? ''));
	const parentChat = useQuery({
		queryKey: ['chat-title', subagent?.parentChatId],
		enabled: Boolean(subagent),
		retry: false,
		staleTime: 60_000,
		queryFn: async () => {
			const parent = (await getChatById(token, subagent?.parentChatId ?? '')) as { title?: string } | null;
			return parent?.title ?? null;
		}
	});
	// Files attached and text typed in one chat are not carried into the next
	// (#217). Declared before the effects below that fill them for the chat now
	// opened (`?load-url=`, `?q=`), so it runs first.
	useOnChatSwitch(id, session.adoptedChatId, () => {
		attachments.clear();
		input.current?.restoreDraft();
		// A rename made here is in the title the next chat loads; one made since in the sidebar would be hidden.
		setRenamed(null);
		// The chat sidebar shows the chat it was opened for: on a phone it would cover the chat a row opened.
		closeChatPanel();
		setFilesFocus(null);
		// Asked for again on coming back: by then listing may start the sandbox anew.
		setFilesAskedIn(null);
	});

	// The Tools switches belong to the chat on screen. A saved chat brings the
	// switches it was left with (chat.features, chat.tool_ids); one without
	// them, or a new chat, takes its one model's defaults (Chat.svelte's
	// setDefaults), as does a new chat whose model changes. Keyed by the chat
	// as well as the model: keyed by the model alone, opening a chat with
	// another model reset the switches, and coming back did not bring them back.
	const switchesFor = useRef<{ chat: string; models: string } | null>(null);
	/** What the switches of the chat on screen are counted against; null until they have been set. */
	const [startedWith, setStartedWith] = useState<Switches | null>(null);
	const switchesNow = useRef<Switches>({ toggles, toolIds });
	switchesNow.current = { toggles, toolIds };
	/** Whether the chat on screen has switches of its own (saved, or changed since it opened). */
	const ownSwitches = useRef(false);
	useEffect(() => {
		if (!tools.isSuccess) return;
		const chat = id ?? `new:${folderId ?? ''}`;
		const adopted = Boolean(id) && id === session.adoptedChatId;
		// A saved chat waits for its own record (the previous chat's lingers for a render or two).
		if (id && !adopted && session.chat?.id !== id) return;
		// One with nothing saved also waits for its own models: until useModelPick sets
		// them they are the previous chat's, whose defaults would leak into this one.
		if (id && !adopted && switchesFor.current?.chat !== id && !savedSwitches(session.chat?.chat)) {
			const own = (session.chat?.chat as { models?: unknown } | undefined)?.models;
			const picked = Array.isArray(own) ? (multipleModels ? own : own.slice(0, 1)) : [];
			if (picked.length && picked.join(',') !== selectedModels.join(',')) return;
		}
		const key = { chat, models: selectedModels.join(',') };
		const last = switchesFor.current;
		if (last?.chat === key.chat && last.models === key.models) return;
		switchesFor.current = key;
		const sameChat = last?.chat === key.chat;
		// A chat started here keeps the switches it was sent with (useChatSession saves them).
		if (adopted && last?.chat.startsWith('new:')) {
			ownSwitches.current = true;
			return;
		}
		const known = (tools.data ?? []).map((t) => t.id);
		const personalTools = (settings as { tools?: string[] } | null)?.tools;
		const first = models.find((m) => m.id === selectedModels[0]);
		const startOf = (always: boolean) => defaultSwitches(first, known, personalTools, buttons, always);
		/** How a chat that has its own switches may have started. */
		const starts = [
			startOf(prefs.webSearchAlways),
			startOf(false),
			...(selectedModels.length > 1 ? [NO_SWITCHES] : [])
		];
		if (!sameChat) {
			ownSwitches.current = false;
			const saved = id ? savedSwitches(session.chat?.chat) : null;
			if (saved) {
				ownSwitches.current = true;
				setToggles(saved.toggles);
				setToolIds(saved.toolIds);
				setStartedWith(nearestStart(saved, starts));
				return;
			}
		} else if (ownSwitches.current) {
			setStartedWith(nearestStart(switchesNow.current, starts));
			return;
		}
		// Where no one model gives defaults, or the model sets none for a switch, the
		// switch stays as it is in this chat (the first chat shown starts from the
		// URL's); another chat starts with it off and no tools.
		const off = NO_SWITCHES.toggles;
		const fresh = !sameChat && last !== null;
		if (selectedModels.length !== 1) {
			// A model added to a chat leaves its switches, and what they are counted against, as they were.
			if (!sameChat) setStartedWith(NO_SWITCHES);
			if (fresh) {
				setToggles(off);
				setToolIds([]);
			}
			return;
		}
		const d = modelDefaults(first, known, personalTools, buttons);
		setStartedWith(startOf(!id && prefs.webSearchAlways));
		if (!search.get('tools') && !search.get('tool-ids')) setToolIds(d.toolIds);
		setToggles((current) => {
			const t = fresh ? off : current;
			return {
				webSearch: (!id && prefs.webSearchAlways && buttons.webSearch) || (d.webSearch ?? t.webSearch),
				imageGeneration: d.imageGeneration ?? t.imageGeneration,
				codeInterpreter: d.codeInterpreter ?? t.codeInterpreter
			};
		});
		// When the chat on screen, its record or its models change.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id, folderId, session.chat, session.adoptedChatId, selectedModels, tools.isSuccess, multipleModels]);

	/**
	 * Saves changed switches with the chat on screen (a new chat's are saved when
	 * it is created). Only the chat's owner can save it, and only once its own
	 * record is here: while the next chat loads, a change stays on this page.
	 * The saves go one at a time, so two quick changes land in order; a failed
	 * one says so and puts the switch back.
	 */
	const chatNow = useRef(id);
	chatNow.current = id;
	const switchSaves = useRef<Promise<unknown>>(Promise.resolve());
	const saveSwitches = (t: Toggles, ids: string[], undo: () => void) => {
		if (!id || isTemporaryChatId(id)) return;
		const owned =
			id === session.adoptedChatId || (session.chat?.id === id && Boolean(user) && session.chat.user_id === user?.id);
		if (!owned) return;
		ownSwitches.current = true;
		const chatId = id;
		switchSaves.current = switchSaves.current
			.then(() => updateChatById(token, chatId, switchesRecord(t, ids)))
			.catch((e) => {
				toastFailure('The Tools switches could not be saved', e);
				if (chatNow.current === chatId) undo();
			});
	};
	const changeToggles = (t: Toggles) => {
		const before = toggles;
		setToggles(t);
		saveSwitches(t, toolIds, () => setToggles(before));
	};
	const changeToolIds = (ids: string[]) => {
		const before = toolIds;
		setToolIds(ids);
		saveSwitches(toggles, ids, () => setToolIds(before));
	};

	// "Web Search in Chat: Always" starts each new chat with search on (it stays
	// off where a selected model can't search: `buttons` checks that).
	useEffect(() => {
		if (!id && prefs.webSearchAlways) setToggles((t) => ({ ...t, webSearch: true }));
	}, [id, prefs.webSearchAlways]);

	// `?youtube=` (from /watch) and `?load-url=` attach that page to a new chat.
	const loadedUrl = useRef(false);
	useEffect(() => {
		if (loadedUrl.current || id) return;
		const yt = search.get('youtube');
		const url = yt ? `https://www.youtube.com/watch?v=${yt}` : search.get('load-url');
		if (!url) return;
		loadedUrl.current = true;
		void attachments.addWeb([url]);
		// Once.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);
	const scroller = useRef<HTMLDivElement>(null);
	const atBottom = useRef(true);
	// The same, for the render: Jump to latest shows while the reader is away from the end (#929).
	const [awayFromEnd, setAwayFromEnd] = useState(false);
	const jumpToLatest = () => {
		const el = scroller.current;
		if (el) el.scrollTop = el.scrollHeight;
		atBottom.current = true;
		setAwayFromEnd(false);
	};

	// A rename made on this page shows at once in the header, the tab and the
	// phone bar; the session keeps the title it loaded until the chat reloads.
	const [renamed, setRenamed] = useState<{ id: string; title: string } | null>(null);
	const title = (id && renamed?.id === id ? renamed.title : null) ?? session.title;
	// Which chat's title is being edited, so opening another chat ends it.
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const renaming = Boolean(id) && renamingId === id;
	const setRenaming = (on: boolean) => setRenamingId(on ? id : null);

	// A chat or folder that is not there says so in the tab as on the page (NAV-3).
	const chatGone = session.missing?.kind === 'not-found';
	const folderGone = folder.isError && isNotFound(folder.error);
	useDocumentTitle(
		chatGone
			? 'Chat not found'
			: folderGone
				? 'Folder not found'
				: // A folder's page is named after the folder (#998) until a chat started there has a title.
					folderId && folder.data && !title
					? folder.data.name
					: prefs.titleInTab
						? title || 'New chat'
						: null
	);
	const setSearchOpen = useUIStore((s) => s.setSearchOpen);
	const openSettings = useSettingsModalStore((s) => s.openSettings);

	/** Set by the reader's own actions (sending, switching versions) to move to the end once, whatever the auto-scroll setting. */
	const scrollOnce = useRef(false);

	// Web search confirmation (the admin's ENABLE_WEB_SEARCH_CONFIRMATION): asked
	// once per chat before the first prompt with search on, and again after
	// search is turned off and on (Chat.svelte's webSearchConfirmed).
	const [searchConfirmed, setSearchConfirmed] = useState(false);
	const [pendingSend, setPendingSend] = useState<{ text: string; files: ChatFile[]; fromInput: boolean } | null>(null);
	useEffect(() => {
		// A chat started here keeps its confirmation when the server names it.
		if (id && id === session.adoptedChatId) return;
		setSearchConfirmed(false);
		setPendingSend(null);
		// Only when the route moves to another chat.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);
	useEffect(() => {
		if (!webSearchOn) setSearchConfirmed(false);
	}, [webSearchOn]);

	/** Sends a prompt now (true if it went, or was queued). */
	const send = (text: string, files: ChatFile[] = []) => {
		// An empty model slot (old saved data): open its picker, which says what to do (FRM-2).
		const emptySlot = atModel ? -1 : selectedModels.indexOf('');
		if (emptySlot >= 0) {
			openModelPicker(emptySlot);
			return false;
		}
		scrollOnce.current = true;
		warnModelsWithoutVision(
			atModel ? [atModel.id] : selectedModels,
			models,
			files,
			session.history,
			toggles.imageGeneration
		);
		const ok = session.submit(text, files, atModel?.id);
		if (ok) attachments.clear();
		return ok;
	};
	const { compact } = session;
	const commands = useMemo(
		() => [{ name: 'compact', detail: 'Summarize earlier messages to free context', run: () => void compact() }],
		[compact]
	);
	/** Sends a new prompt, or first asks to confirm web search; false keeps it in the input meanwhile. */
	const requestSend = (text: string, files: ChatFile[] = [], fromInput = false) => {
		// An empty prompt goes straight to send's own "Please enter a prompt".
		if (!needsWebSearchConfirm(config, webSearchOn, searchConfirmed) || (!text.trim() && !files.length))
			return send(text, files);
		setPendingSend({ text, files, fromInput });
		return false;
	};
	/** A suggestion or follow-up: sent, or put in the input when the user prefers that. */
	const applyPrompt = (text: string, insert: boolean) => {
		if (!insert) return void requestSend(text);
		input.current?.setText(text);
		input.current?.focus();
	};

	// A saved chat brings its own models; a new one picks them (URL, folder, user, defaults).
	const modelsChosen = useModelPick(session.chat, folder, setSelectedModels);
	// A send before the page has chosen its models waits for them, and for the tools
	// whose defaults they may turn on, in the box, which says so (#373, #659).
	const heldSend = useHeldSend(
		modelsChosen && (tools.isSuccess || tools.isError),
		id ?? `new:${folderId ?? ''}`,
		(text, files) => requestSend(text, files, true),
		() => input.current?.submit()
	);

	// In a running sub-agent's chat a message goes to the sub-agent, which reads it before its next step (steer).
	// One it can no longer take (it has finished: 409) is sent as a new turn in its chat instead; one with files
	// is too, since the sub-agent takes only text. A failure puts the text back in the box.
	const steering = Boolean(subagent) && session.generating;
	const sendNow = useRef(heldSend.send);
	sendNow.current = heldSend.send;
	const submitMessage = (text: string, files: ChatFile[]) => {
		// A sub-agent takes plain text: skills picked with `/` cannot go with a steer, so their tags are left off it.
		const plain = splitSkillTags(text).text.trim();
		if (!steering || !id || files.length || !plain) return heldSend.send(text, files);
		const chatId = id;
		sendSubagentMessage(token, chatId, plain)
			.then((result) => {
				if (result === 'queued') return void toast.success('Sent. The sub-agent reads it before its next step.');
				if (chatNow.current !== chatId) {
					toast.error("The sub-agent had finished, so your message wasn't sent. Send it in its chat.");
					return;
				}
				if (sendNow.current(text, [])) toast.info('The sub-agent had finished, so your message starts a new turn.');
				else input.current?.setText(plain);
			})
			.catch((error) => {
				toastFailure("Couldn't send your message to the sub-agent", error);
				if (chatNow.current === chatId) input.current?.setText(plain);
			});
		return true;
	};

	// `?temporary-chat=true` (also the New Temporary Chat shortcut) switches a new chat to temporary.
	useEffect(() => {
		if (search.get('temporary-chat') !== 'true' || id) return;
		if (temporaryAllowed) setTemporary(true);
		const next = new URLSearchParams(search);
		next.delete('temporary-chat');
		setSearch(next, { replace: true });
	}, [search, id, temporaryAllowed, setSearch]);

	// `?note=<id>` (a note's "Ask in a new chat", "Explain in a new chat") attaches that note to a
	// new chat the way Attach notes does, and a quoted selection from the note's page (navigation
	// state, not the URL) starts the composer's draft. Each is applied once and then taken out of
	// the history entry, so a reload or Back does not repeat it (#1135). Where notes are off, ignored;
	// on a saved chat the parameter is only dropped.
	const notesEnabled = canUseFeature('notes', user, config);
	const noteAsked = useRef<string | null>(null);
	const [pendingDraft, setPendingDraft] = useState<string | null>(null);
	const addNote = attachments.addItem;
	useEffect(() => {
		const noteId = search.get('note');
		if (!noteId) noteAsked.current = null;
		if (!noteId || !notesEnabled || noteAsked.current === noteId) return;
		noteAsked.current = noteId;
		const draft = (location.state as NoteChatState | null)?.draft;
		const next = new URLSearchParams(search);
		next.delete('note');
		setSearch(next, { replace: true, state: null });
		if (id) return;
		if (draft) setPendingDraft(draft);
		getNoteById(token, noteId)
			.then((note: { id: string; title?: string } | null) => {
				if (!note?.id) throw new Error('not found');
				addNote({ type: 'note', id: note.id, name: note.title || 'Untitled', description: 'Note' } as ChatFile);
			})
			.catch((error) =>
				toastFailure("Couldn't attach the note. It may have been deleted, or you may not have access to it.", error)
			);
	}, [search, id, notesEnabled, location.state, token, addNote, setSearch]);
	// The draft waits for the composer and for the models, as `?q=` does, and is spent only once it is in the box.
	useEffect(() => {
		if (pendingDraft === null || id || !input.current || !selectedModels[0]) return;
		input.current.setText(pendingDraft);
		input.current.focus();
		setPendingDraft(null);
	}, [pendingDraft, id, selectedModels]);

	// `?q=` fills the input and (unless `submit=false`) sends it, once models are
	// chosen. The send waits like an early one, so it goes with the models'
	// default tools and switches, set in this same commit (#659).
	const consumed = useRef(false);
	const holdSend = heldSend.hold;
	useEffect(() => {
		const q = search.get('q');
		if (!q || consumed.current || id || !selectedModels.length || !selectedModels[0]) return;
		consumed.current = true;
		input.current?.setText(q);
		if ((search.get('submit') ?? 'true') === 'true') holdSend();
		const next = new URLSearchParams(search);
		next.delete('q');
		next.delete('submit');
		setSearch(next, { replace: true });
	}, [search, id, selectedModels, holdSend, setSearch]);

	// Stay pinned to the newest message while it streams, unless the reader
	// scrolled up or turned "Response Auto-Scroll" off; the reader's own
	// actions still move to the end once.
	useLayoutEffect(() => {
		const el = scroller.current;
		if (el && (scrollOnce.current || (prefs.scrollOnResponse && atBottom.current))) el.scrollTop = el.scrollHeight;
		scrollOnce.current = false;
	}, [session.history, prefs.scrollOnResponse]);

	const onBranch = useCallback(
		(h: History) => {
			if (prefs.scrollOnBranch) scrollOnce.current = true;
			session.setHistory(h);
			void session.save(h);
		},
		[session, prefs.scrollOnBranch]
	);

	// Controls edits the chat's own params; a saved chat keeps them (debounced).
	const saveParams = useParamsAutosave(id, token);
	const changeParams = (p: typeof session.params) => {
		session.setParams(p);
		saveParams(p);
	};
	// The models the next message goes to, for the composer's effort menu.
	const targetModels = useMemo(
		() => (atModel ? [atModel] : models.filter((m) => selectedModels.includes(m.id))),
		[atModel, models, selectedModels]
	);
	// The canvas (CNV-1) and the chat sidebar share the one side panel (CNV-2): opening either closes the other.
	const branch = useMemo(() => messagesList(session.history, session.history.currentId), [session.history]);
	const isLg = useLgUp();
	// A workspace file in the canvas (`?canvas=ws:<path>`) is read from this saved chat's workspace, its size from the tree.
	const treeClient = useQueryClient();
	const workspaceChatId = session.chatId && !isTemporaryChatId(session.chatId) ? session.chatId : null;
	const canvas = useCanvas(branch, session.loading, {
		chatId: workspaceChatId,
		sizeOf: (path) => listedEntry(treeClient, workspaceChatId, path)?.size ?? null
	});
	const canvasOpen = canvas.openId !== null;
	const autoOpened = useCanvasAutoOpen({
		history: branch,
		generating: session.generating,
		enabled: prefs.canvasAutoOpen,
		isLg,
		canvas
	});
	// A canvas already open on arriving (a `?canvas=` link) counts as just opened: a sidebar left open in the store
	// closes, rather than coming back when the canvas closes or being toggled while hidden.
	const sideWas = useRef({ canvasOpen: false, sidebarOpen: chatPanel.open });
	useEffect(() => {
		const was = sideWas.current;
		if (canvasOpen && !was.canvasOpen) closeChatPanel();
		else if (chatPanel.open && !was.sidebarOpen && canvasOpen) canvas.close();
		sideWas.current = { canvasOpen, sidebarOpen: chatPanel.open };
	}, [canvasOpen, chatPanel.open, closeChatPanel, canvas.close]);
	const sidebarOpen = chatPanel.open && !canvasOpen;
	const navigate = useNavigate();
	const stopAgent = async (chatId: string) => {
		try {
			// The task-stop path a reply's own Stop uses: the parent gets the cancellation as the delegation's result.
			await stopTasksByChatId(token, chatId);
		} catch (error) {
			toastFailure("Couldn't stop the sub-agent", error);
			return;
		}
		agents.refetch();
	};
	const openSidebar = (at?: ChatPanelPlace) => {
		if (canvasOpen) canvas.close();
		openChatPanel(at);
	};
	// The model or Run can write a workspace only where the code interpreter or code execution is on.
	const codeOn = Boolean(config?.features?.enable_code_interpreter || config?.features?.enable_code_execution);
	const filesAsked = filesAskedIn !== null && filesAskedIn === session.chatId;
	const files = useWorkspaceFiles(session.chatId, sidebarOpen && filesAsked && codeOn);
	// Back to files: the canvas closes and the panel reopens at Files, with its folders as they were.
	const backToFiles = () => {
		setFilesFocus(workspacePathOf(canvas.openId));
		setFilesAskedIn(session.chatId);
		openSidebar('files');
	};
	// A saved version of a document joins the next message (docs/plans/canvas.md, C16); a temporary chat has no
	// server files to attach, and the file limit counts it as any other.
	const inTemporary = temporary && !id;
	const maxFiles = uploadCountLimit(config as { file?: { max_count?: number | null } } | null);
	const attachedCount = attachments.files.length;
	const attachedIds = attachments.files.map((f) => f.id).join();
	const addAttachment = attachments.addItem;
	const attach = useCallback(
		(file: ChatFile) => {
			if (inTemporary) {
				toast.error('A temporary chat keeps no files to attach.');
				return false;
			}
			if (attachedIds.split(',').includes(String(file.id))) return true;
			if (maxFiles !== null && attachedCount + 1 > maxFiles) {
				toast.error(`You can only chat with a maximum of ${maxFiles} file(s) at a time.`);
				return false;
			}
			addAttachment(file);
			return true;
		},
		[inTemporary, maxFiles, attachedCount, attachedIds, addAttachment]
	);
	// The chat's owner alone may write into its workspace (the write-back route's rule): an admin reading it may not.
	const ownChat = Boolean(user) && session.chat?.user_id === user?.id;
	const canvasContext = useMemo(
		() => ({ openId: canvas.openId, open: canvas.open, attach, generating: session.generating, ownChat }),
		[canvas.openId, canvas.open, attach, session.generating, ownChat]
	);

	const actions = useMessageActions(session);
	const [citation, setCitation] = useState<Citation | null>(null);
	const queryClient = useQueryClient();
	const runner = codeRunner(config, token, user);
	const handlers: MessageHandlers = {
		...actions,
		onBranch,
		citationsFor: (modelId) => models.find((m) => m.id === modelId)?.info?.meta?.capabilities?.citations !== false,
		onRegenerate: (m) => void session.regenerate(m),
		onTryAnotherModel: () => openModelPicker(),
		onFollowUp: (text) => applyPrompt(text, prefs.insertFollowUp),
		onToolCallResolved: () => void session.reload(),
		// A run may have hit the workspace limit: the deletion dialog asks for the waiting workspaces again.
		onRun:
			runner &&
			((code, chatId) =>
				runner(code, chatId).finally(
					() => void queryClient.invalidateQueries({ queryKey: PENDING_WORKSPACE_IDS_KEY })
				)),
		// A citation `[n]` (or `n#chunk`) is the n-th grouped source, 1-based.
		onSourceClick: (m, id) => setCitation(citationsOf(m.sources)[citationIndex(id)] ?? null)
	};

	const changeModels = (ids: string[]) => {
		setSelectedModels(ids);
		if (id && !session.generating) void updateChatById(token, id, { models: ids }).catch((e) => toast.error(`${e}`));
	};

	const empty = !session.history.currentId;
	const firstModel = models.find((m) => m.id === selectedModels[0]);

	// A link to a chat or folder that is not there says so in place and keeps
	// its URL (NAV-3); one that failed to load offers to try again (STA-4).
	const searchChats = (
		<Button variant="outline" onClick={() => setSearchOpen(true)}>
			<Search aria-hidden /> Search chats
		</Button>
	);
	const newChat = (
		<Button asChild>
			<Link to="/">
				<SquarePen aria-hidden /> New chat
			</Link>
		</Button>
	);
	const gone = chatGone ? (
		<Gone
			level={2}
			title="This chat no longer exists."
			description="It may have been deleted or archived, or the link may be mistyped."
			actions={
				<>
					{newChat}
					{searchChats}
					<Button variant="outline" onClick={() => openSettings('archived_chats')}>
						<Archive aria-hidden /> Archived chats
					</Button>
				</>
			}
		/>
	) : session.missing ? (
		<LoadFailed
			what="this chat"
			error={session.missing.error}
			onRetry={() => void session.reload()}
			retrying={session.loading}
		/>
	) : folderGone ? (
		<Gone
			title="This folder no longer exists."
			description="It may have been deleted, or the link may be mistyped."
			actions={
				<>
					{newChat}
					{searchChats}
				</>
			}
		/>
	) : folder.isError ? (
		<LoadFailed
			what="this folder"
			error={folder.error}
			onRetry={() => void folder.refetch()}
			retrying={folder.isFetching}
		/>
	) : null;
	const isMd = useMdUp();
	const fileDrag = useFileDrag();
	// A temporary chat with messages says so for as long as it lasts, and a reload asks first (#1080).
	const temporaryLive = temporary && !id && !empty;
	useLeaveWarning(temporaryLive);
	const iconSize = isMd ? 'icon-sm' : 'icon';
	/** A new chat on a wide screen: the greeting and the message box in the middle. A folder's page needs the room for its chats. */
	const centred = isMd && empty && !session.loading && !folderId;
	const changedParams = overriddenCount(session.params);
	const toggleSidebar = () => (sidebarOpen ? closeChatPanel() : openSidebar());
	const contextMeter = <ContextMeter reading={contextReading} onOpen={() => openSidebar('context')} phone={!isMd} />;
	const attachAllowed = { canUpload: canUploadFiles(user), canWeb: canUploadWeb(user), notesEnabled };
	// Here, not in either toolbar: turning a phone on its side swaps those, and
	// an open dialog, or the camera, must come back to the same place.
	const attachMenu = useAttach({
		...attachAllowed,
		onFiles: attachments.addFiles,
		onWeb: (urls: string[]) => void attachments.addWeb(urls),
		onItem: attachments.addItem,
		onPrompt: (prompt: Prompt) => input.current?.insertPrompt(prompt)
	});
	const toolProps = {
		tools: tools.data ?? [],
		toolIds,
		onToolIds: changeToolIds,
		buttons,
		toggles,
		onToggles: changeToggles,
		// Before they are set, nothing has been changed.
		defaults: startedWith ?? { toggles, toolIds }
	};
	const effortProps = {
		models: targetModels,
		value: session.params.reasoning_effort,
		personalDefault: (settings as { params?: Record<string, unknown> } | null)?.params?.reasoning_effort,
		onChange: (effort: string | undefined) => changeParams({ ...session.params, reasoning_effort: effort })
	};
	const chatMenu = id && (
		<ChatMenu
			chatId={id}
			title={title}
			size={iconSize}
			onRename={() => setRenaming(true)}
			phone={isMd ? undefined : { changed: changedParams, onActivity: toggleSidebar }}
		/>
	);
	const suggestions = (
		<ChatSuggestions model={firstModel} onSelect={(prompt) => applyPrompt(prompt, prefs.insertSuggestion)} />
	);
	const headerActions = (
		<>
			{temporaryLive
				? isMd && <TemporaryNotice />
				: !id &&
					temporaryAllowed && (
						<TemporaryToggle
							on={temporary}
							disabled={temporaryEnforced}
							onToggle={() => setTemporary((t) => !t)}
							size={iconSize}
						/>
					)}
			{/* A phone has it in the menu, except while sub-agents run and it counts them. */}
			{(isMd || agents.running > 0) && (
				<ChatSidebarButton
					running={agents.running}
					changed={changedParams}
					open={sidebarOpen}
					phone={!isMd}
					onClick={toggleSidebar}
				/>
			)}
			{!isMd && contextMeter}
			{!isMd && !id && <UnsavedChatMenu phone={{ changed: changedParams, onActivity: toggleSidebar }} />}
			{!isMd && chatMenu}
		</>
	);
	if (gone) return <div className="flex h-full min-h-0 w-full flex-col justify-center overflow-y-auto">{gone}</div>;

	return (
		<CanvasContext.Provider value={canvasContext}>
			<div className="flex h-full min-h-0 w-full">
				<div
					className="relative isolate flex h-full min-h-0 min-w-0 flex-1 flex-col"
					onDragEnter={fileDrag.onDragEnter}
					onDragLeave={fileDrag.onDragLeave}
					onDragOver={(e) => {
						if (e.dataTransfer.types.includes('Files')) e.preventDefault();
					}}
					onDrop={(e) => {
						fileDrag.onDrop();
						if (!e.dataTransfer.files.length) return;
						e.preventDefault();
						attachments.addFiles(Array.from(e.dataTransfer.files));
					}}
				>
					<DropOverlay shown={fileDrag.dragging} />
					{prefs.backgroundImageUrl && (
						// The user's chat background, behind a wash that keeps the text readable.
						<div
							aria-hidden
							data-testid="chat-background"
							className="pointer-events-none absolute inset-0 -z-10 bg-cover bg-center bg-no-repeat"
							style={{ backgroundImage: cssUrl(prefs.backgroundImageUrl) }}
						>
							<div className="bg-background/85 absolute inset-0" />
						</div>
					)}
					{isMd ? (
						// On a phone, toasts and the connection banner start below this row (FBK-2).
						<header data-page-top className="flex min-h-12 items-center gap-1 px-4 py-2">
							{id && (
								<ChatTitle
									chatId={id}
									title={title}
									editing={renaming}
									onEditingChange={setRenaming}
									onRenamed={(t) => setRenamed({ id, title: t })}
								/>
							)}
							{chatMenu}
							<div className="ml-auto flex shrink-0 items-center gap-2 pl-2">{headerActions}</div>
						</header>
					) : (
						// A phone has one header row, the app bar (#1091): the chat's name over its
						// model, which opens the picker, then these.
						<>
							<ShellBarHeading>
								<ModelSelector
									heading={id ? title || 'Chat' : 'New chat'}
									models={models}
									selected={selectedModels}
									onChange={changeModels}
									disabled={session.generating}
								/>
							</ShellBarHeading>
							<ShellBarPortal>{headerActions}</ShellBarPortal>
						</>
					)}
					{id && !isMd && (
						<RenameChatDialog
							chatId={id}
							title={title}
							open={renaming}
							onOpenChange={setRenaming}
							onRenamed={(t) => setRenamed({ id, title: t })}
						/>
					)}

					{session.loading ? (
						<div className="flex flex-1 items-center justify-center">
							<Spinner className="size-5" />
						</div>
					) : empty ? (
						// On a short phone the bar's buttons float over the top: the page's first row starts below them (A11Y-5).
						<div className={`flex min-h-0 flex-1 flex-col ${SHORT_PHONE_TOP}`}>
							{folderId ? (
								// The folder's own page (#998): its name, instructions and chats, above the message box.
								folder.data ? (
									<FolderHome folder={folder.data} />
								) : (
									<div
										aria-hidden
										className="mx-auto w-full max-w-3xl flex-1 px-6 py-8"
										data-testid="folder-home-loading"
									>
										<div className="bg-surface-3 h-7 w-48 animate-pulse rounded-lg" />
									</div>
								)
							) : (
								<>
									{!id && <ChatBanners />}
									<div
										className={cn(
											'flex min-h-0 flex-1 flex-col overflow-y-auto',
											// The safe form, so a greeting taller than the room scrolls from its top.
											centred ? '[justify-content:safe_end]' : '[justify-content:safe_center]'
										)}
									>
										<ChatGreeting temporary={temporary && !id} />
										{!centred && suggestions}
									</div>
								</>
							)}
						</div>
					) : (
						<div
							ref={scroller}
							// The first message starts below the short phone's floating buttons, and scrolls under them.
							// `relative` makes this the containing block of the messages' absolutely placed parts (each
							// reply's `sr-only` text): without it they were placed against the column outside this
							// scroller, so they escaped its clipping and let the page scroll past the end of the chat.
							className={`relative min-h-0 flex-1 overflow-y-auto ${SHORT_PHONE_TOP}`}
							data-testid="chat-messages"
							onScroll={(e) => {
								const el = e.currentTarget;
								atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
								setAwayFromEnd(!atBottom.current);
							}}
						>
							<ChatMessages history={session.history} h={handlers} chatId={session.chatId} />
						</div>
					)}
					{!session.loading && !empty && (
						// Centred just above the composer, whatever its height.
						<div className="relative h-0">
							<JumpToLatest
								shown={awayFromEnd}
								streaming={session.generating}
								onJump={jumpToLatest}
								scroller={scroller}
								className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2"
							/>
						</div>
					)}

					{temporaryLive && !isMd && (
						// The phone bar has no room for it beside the chat's name: above the composer instead.
						<div className="flex justify-center px-4 pt-2">
							<TemporaryNotice />
						</div>
					)}
					{attachMenu.elements}
					<ChatInput
						ref={input}
						draftKey={user ? draftKeyFor(user.id, id, folderId) : undefined}
						generating={session.generating}
						commands={commands}
						busy={session.compacting ? 'Summarizing earlier messages…' : null}
						queued={session.queue}
						onRemoveQueued={session.removeQueued}
						onStop={() => void session.stop()}
						files={attachments.files}
						onRemoveFile={attachments.remove}
						onAddItem={attachments.addItem}
						onAddWeb={(urls) => void attachments.addWeb(urls)}
						onPasteFiles={attachments.addFiles}
						models={models}
						atModel={atModel}
						onAtModel={setAtModel}
						above={
							<>
								{subagent && id && !bannerHidden && (
									<SubagentBanner
										parentChatId={subagent.parentChatId}
										parentTitle={parentChat.data ?? null}
										running={session.generating}
										onClose={() => {
											hideSubagentBanner(id);
											setHiddenBanner(id);
											// The button goes with the note: focus moves to the message box below it, not to the page.
											input.current?.focus();
										}}
									/>
								)}
								<PlanList chatId={session.chatId} plan={session.plan} generating={session.generating} phone={!isMd} />
							</>
						}
						add={
							isMd ? (
								<AddMenu attach={attachMenu} allowed={attachAllowed} tools={toolProps} />
							) : (
								<ComposerSheet attach={attachMenu} allowed={attachAllowed} tools={toolProps} effort={effortProps} />
							)
						}
						pill={!isMd}
						below={
							<>
								{contextMeter}
								<ModelSelector
									models={models}
									selected={selectedModels}
									onChange={changeModels}
									disabled={session.generating}
								/>
								<EffortMenu {...effortProps} />
							</>
						}
						onSubmit={submitMessage}
						waiting={heldSend.waiting}
						onCancelWaiting={heldSend.cancel}
						wide={prefs.widescreen}
						placeholder={
							steering
								? 'Write to the sub-agent while it works'
								: folderId && folder.data
									? `New chat in ${folder.data.name}`
									: undefined
						}
						// Until the chat on screen has loaded, a message would be built on the previous one (docs/history/code-review.md L11).
						disabled={session.loading}
						onPasteText={
							prefs.largeTextAsFile ? (file) => attachments.addFiles([file], { context: 'full' }) : undefined
						}
					/>
					{/* After the box and not around it, so the box stays the same element when the first message moves it down. */}
					{centred && <div className="min-h-0 flex-1 overflow-y-auto pt-2">{suggestions}</div>}
					<ConfirmDialog
						open={pendingSend !== null}
						onOpenChange={(open) => !open && setPendingSend(null)}
						onCloseAutoFocus={(e) => {
							// Back to the message box, where the prompt still is after Cancel.
							e.preventDefault();
							input.current?.focus();
						}}
						title="Use Web Search?"
						confirmLabel="Continue"
						onConfirm={() => {
							const p = pendingSend;
							setSearchConfirmed(true);
							setPendingSend(null);
							if (p && send(p.text, p.files) && p.fromInput) input.current?.setText('');
						}}
					>
						<SafeMarkdown text={webSearchConfirmText(config)} className="text-sm" />
					</ConfirmDialog>
					{/* A dialog the server sent over the socket comes first; a stored ask_user question waits behind it. */}
					<ServerDialogs
						dialog={session.dialog ?? askUser.dialog}
						onClose={session.dialog ? session.closeDialog : askUser.close}
					/>
					<CitationDialog
						source={citation}
						onClose={() => setCitation(null)}
						// A file the chat already holds opens as that document, not as a second one.
						onOpenFile={(fileId) =>
							canvas.open(canvas.documents.some((d) => d.id === fileId) ? fileId : `file:${fileId}`)
						}
					/>
				</div>
				{/* One side panel (CNV-2): the canvas while a document is open, else the chat sidebar. */}
				<CanvasPanel
					canvas={canvas}
					focusOnOpen={canvas.openId !== autoOpened}
					editable={!inTemporary}
					onBackToFiles={files.saved && codeOn ? backToFiles : undefined}
				/>
				<ChatSidebar
					open={sidebarOpen}
					onClose={closeChatPanel}
					chatId={session.chatId}
					loading={session.loading}
					at={chatPanel.at}
					asked={chatPanel.asked}
					onGo={openChatPanel}
					// As the pinned plan shows it: with no reply running, nothing is in progress.
					plan={session.plan}
					generating={session.generating}
					agents={agents}
					onOpenAgent={(chatId) => navigate(`/c/${chatId}`)}
					onStopAgent={stopAgent}
					files={files}
					workspace={codeOn}
					filesAsked={filesAsked}
					onAskFiles={() => setFilesAskedIn(session.chatId)}
					focusPath={filesFocus}
					onFocused={clearFilesFocus}
					onOpenFile={(entry) => canvas.open(workspaceCanvasId(entry.path))}
					context={contextReading}
					changed={changedParams}
					controls={
						<ChatControls
							params={session.params}
							onParams={changeParams}
							files={session.chatFiles}
							admin={admin}
							defaults={(settings as { params?: Record<string, unknown> } | null)?.params}
						/>
					}
				/>
			</div>
		</CanvasContext.Provider>
	);
}
