import { useQuery } from '@tanstack/react-query';
import { ArrowUp, BookOpen, FileText, Globe, Image as ImageIcon, Loader2, Sparkles, Square, X } from 'lucide-react';
import { forwardRef, type ReactNode, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Tip } from '@/components/common/Tip';
import { ProfileAvatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { RowButton } from '@/components/ui/row-button';
import { searchKnowledgeBases, searchKnowledgeFiles } from '@/lib/apis/knowledge';
import { getSkills } from '@/lib/apis/skills';
import {
	commandAt,
	fillPromptVariables,
	isImageFile,
	isUrl,
	replaceCommand,
	replaceInputVariables
} from '@/lib/chat/attachments';
import { loadDraft, saveDraft } from '@/lib/chat/drafts';
import type { ChatFile } from '@/lib/chat/history';
import { PASTED_TEXT_LIMIT } from '@/lib/chat/prefs';
import { promptVariables } from '@/lib/chat/request';
import { type PickedSkill, skillTagPrefix, splitSkillTags } from '@/lib/chat/skillTags';
import { useUserSettings } from '@/lib/settings/userSettings';
import { useAuthStore } from '@/lib/stores/authStore';
import { cn } from '@/lib/utils';
import { useDebouncedValue } from '@/lib/utils/useDebouncedValue';
import { extractInputVariables } from '@/lib/utils/variables';
import { InputVariablesDialog } from './InputVariablesDialog';
import { notServed } from './localModels';
import { ModelRow, modelImage } from './ModelSelector';
import type { ChatModel } from './useModels';

/**
 * `submit` sends what the box holds now, as Enter would. `setText` fills the
 * box and keeps it as the draft; `setText('')` is for a message the page sent
 * itself (after confirming web search), so its draft is kept until the reply
 * ends, as a send from the box is. `restoreDraft` puts back the draft kept for
 * `draftKey`, unless that draft was just sent.
 */
export type ChatInputHandle = {
	focus: () => void;
	setText: (text: string) => void;
	submit: () => void;
	restoreDraft: () => void;
	/** Puts a saved prompt's text in at the caret, its `{{variables}}` filled (the `+` menu's Insert prompt). */
	insertPrompt: (prompt: Prompt) => void;
};

/** The placeholder is an example, not the label (FRM-1); a phone gets the short one, so it is never clipped. */
const PLACEHOLDER = 'Message. Type / for skills, # for files, @ for a model';
const PLACEHOLDER_SHORT = 'Message';

const NO_COMMANDS: SlashCommand[] = [];

/** A touch screen (a coarse pointer): Enter there is a new line, and only the Send button sends (#947). */
const isTouch = () => window.matchMedia?.('(pointer: coarse)').matches ?? false;

export type Prompt = { command: string; content: string; title?: string; name?: string };
/** A skill as `GET /skills/` lists it, reduced to what `/` uses. `meta.user_invocable` comes with Phase 2's frontmatter. */
type ListedSkill = {
	id: string;
	name: string;
	description?: string | null;
	is_active?: boolean;
	meta?: { user_invocable?: boolean } | null;
};
/** A command of the app itself, typed or picked like a skill (`/compact`): it runs, and nothing is sent. */
export type SlashCommand = { name: string; detail: string; run: () => void };
type Suggestion =
	| { kind: 'command'; key: string; label: string; detail: string; command: SlashCommand }
	| { kind: 'skill'; key: string; label: string; detail: string; skill: PickedSkill }
	| { kind: 'item'; key: string; label: string; detail: string; item: ChatFile }
	| { kind: 'web'; key: string; label: string; detail: string; url: string }
	| { kind: 'model'; key: string; label: string; detail: string; model: ChatModel };

function FileChip({ file, onRemove }: { file: ChatFile; onRemove: () => void }) {
	const uploading = file.status === 'uploading';
	const image = isImageFile(file);
	const icon = uploading ? (
		<Loader2 className="size-3.5 animate-spin" />
	) : image ? (
		<ImageIcon className="size-3.5" />
	) : file.type === 'collection' ? (
		<BookOpen className="size-3.5" />
	) : file.type === 'text' && file.url ? (
		<Globe className="size-3.5" />
	) : (
		<FileText className="size-3.5" />
	);
	return (
		<div
			className="bg-muted/50 flex max-w-56 items-center gap-1.5 rounded-xl border px-2 py-1 text-xs"
			data-testid="input-file"
		>
			{icon}
			<span className="truncate">{String(file.name ?? 'File')}</span>
			<Button
				type="button"
				variant="ghost"
				size="icon-xs"
				aria-label={`Remove ${String(file.name ?? 'file')}`}
				onClick={onRemove}
			>
				<X className="size-3" />
			</Button>
		</div>
	);
}

function SkillChip({ skill, onRemove }: { skill: PickedSkill; onRemove: () => void }) {
	return (
		<li
			className="bg-muted/50 flex max-w-56 items-center gap-1.5 rounded-xl border px-2 py-1 text-xs"
			data-testid="input-skill"
		>
			<Sparkles aria-hidden className="size-3.5" />
			<span className="truncate">{skill.name}</span>
			<Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove skill ${skill.name}`} onClick={onRemove}>
				<X className="size-3" />
			</Button>
		</li>
	);
}

/**
 * The chat's message box (chat/MessageInput.svelte, in its plain-text mode
 * -- the one the Svelte app uses when "Rich Text Input" is off). Enter sends
 * and Shift+Enter is a new line; with "Ctrl+Enter to send" on, those swap.
 * On a touch screen Enter is always a new line and the Send button sends
 * (#947), as the Svelte app did.
 * Typing `/` at the start offers the user's skills: a picked one becomes a
 * chip, and goes to the model whole with this message only (`skillTags`).
 * Saved prompts come from the `+` menu instead (`insertPrompt`: their
 * `{{variables}}` filled from the user's details, or asked for). The page's own
 * `commands` are in the `/` list too; one runs when picked, or sent as the
 * whole message. `#` offers
 * knowledge and web pages, `@` a model to answer just this message. While a reply is being written
 * the button stops it, and anything sent meanwhile is listed as queued.
 */
export const ChatInput = forwardRef<
	ChatInputHandle,
	{
		onSubmit: (text: string, files: ChatFile[]) => boolean;
		onStop: () => void;
		generating: boolean;
		commands?: SlashCommand[];
		/** Work on the chat that a message sent now waits for, said above the box ("Summarizing earlier messages…"). */
		busy?: string | null;
		queued: { id: string; prompt: string }[];
		onRemoveQueued: (id: string) => void;
		placeholder?: string;
		/** The one button at the box's start, before the text (+). */
		add?: ReactNode;
		files?: ChatFile[];
		onRemoveFile?: (itemId: string) => void;
		onAddItem?: (item: ChatFile) => void;
		onAddWeb?: (urls: string[]) => void;
		onPasteFiles?: (files: File[]) => void;
		models?: ChatModel[];
		atModel?: ChatModel | null;
		onAtModel?: (m: ChatModel | null) => void;
		/** Widescreen mode: the input spans the page, like the messages. */
		wide?: boolean;
		/** Shown above the queued messages, at the box's width (the chat's plan). */
		above?: ReactNode;
		/** The quiet row under the box, at its end (the context meter, the model, the effort); not on a phone. */
		below?: ReactNode;
		/** The phone's form (LAY-9): the same one row with round 44 px buttons, in a pill; no `below`. */
		pill?: boolean;
		/** Set when "Paste Large Text as File" is on: long pasted text arrives here as a .txt file. */
		onPasteText?: (file: File) => void;
		/** Nothing can be typed or sent (the chat is still loading). */
		disabled?: boolean;
		/** A send waits for the page to choose its models (useHeldSend): the box says so, and `onCancelWaiting` calls it off. */
		waiting?: boolean;
		onCancelWaiting?: () => void;
		/**
		 * Where the unsent text is kept (lib/chat/drafts: the chat id, or
		 * `new:<folder id>`). It is saved on every change and read back on
		 * mount and by `restoreDraft`. A sent message's draft is kept until the
		 * server has answered (the reply ends while still signed in), so text
		 * sent into an expired session is back after signing in (#1061).
		 */
		draftKey?: string;
	}
>(function ChatInput(
	{
		onSubmit,
		onStop,
		generating,
		commands = NO_COMMANDS,
		busy = null,
		queued,
		onRemoveQueued,
		placeholder,
		add,
		files = [],
		onRemoveFile,
		onAddItem,
		onAddWeb,
		onPasteFiles,
		models = [],
		atModel,
		onAtModel,
		above,
		below,
		pill = false,
		wide = false,
		onPasteText,
		disabled = false,
		waiting = false,
		onCancelWaiting,
		draftKey
	},
	ref
) {
	const token = useAuthStore((s) => s.token) ?? '';
	const user = useAuthStore((s) => s.user);
	const [text, setText] = useState(() => (draftKey ? loadDraft(draftKey) : ''));
	/** The draft of a message sent and not yet answered: cleared once the reply ends while signed in. */
	const sent = useRef<string | null>(null);
	const wasGenerating = useRef(generating);
	const signedOut = useAuthStore((s) => s.status === 'anonymous');
	useEffect(() => {
		const ended = wasGenerating.current && !generating;
		wasGenerating.current = generating;
		// Signed out: a 401 ends the session before the reply fails, so the draft is kept for after sign-in.
		if (!ended || sent.current === null || signedOut) return;
		saveDraft(sent.current, '');
		sent.current = null;
	}, [generating, signedOut]);
	const [cursor, setCursor] = useState(0);
	const [selected, setSelected] = useState<number | null>(null);
	const [dismissed, setDismissed] = useState<string | null>(null);
	const [variables, setVariables] = useState<{ vars: Record<string, any>; text: string } | null>(null);
	const [picked, setPicked] = useState<PickedSkill[]>([]);
	// Skills are picked for one message in one chat: another chat's box starts without them.
	const [pickedFor, setPickedFor] = useState(draftKey);
	if (pickedFor !== draftKey) {
		setPickedFor(draftKey);
		setPicked([]);
	}
	const area = useRef<HTMLTextAreaElement>(null);
	const { settings } = useUserSettings();
	const ctrlEnter = Boolean((settings as Record<string, unknown> | null)?.ctrlEnterToSend);
	useImperativeHandle(ref, () => ({
		focus: () => area.current?.focus(),
		setText: (t) => {
			setText(t);
			if (!draftKey) return;
			if (t) {
				saveDraft(draftKey, t);
				if (sent.current === draftKey) sent.current = null;
			} else sent.current = draftKey;
		},
		submit: () => {
			// Nothing to send (the box was emptied meanwhile): nothing to refuse either.
			if (text.trim() || files.length || picked.length) submit();
		},
		restoreDraft: () => {
			// A draft sent and not yet answered stays out of the box (back in this chat mid-reply).
			const draft = draftKey && sent.current !== draftKey ? loadDraft(draftKey) : '';
			setText(draft);
			setCursor(draft.length);
		},
		insertPrompt: (prompt) => void insertPrompt(prompt)
	}));
	const edit = (next: string) => {
		setText(next);
		if (!draftKey) return;
		saveDraft(draftKey, next);
		// New text in the same box replaces what was sent; another chat's sent draft is still waiting.
		if (sent.current === draftKey) sent.current = null;
	};

	const command = commandAt(text, cursor);
	const active = command && `${command.trigger}${command.start}` !== dismissed ? command : null;
	const q = useDebouncedValue(active?.query ?? '', 150);

	// Enabled skills the user can read, less those whose SKILL.md says `user-invocable: false`.
	const skills = useQuery({
		queryKey: ['chat-skills'],
		enabled: active?.trigger === '/',
		staleTime: 60_000,
		queryFn: async () => {
			const res = await getSkills(token).catch(() => null);
			return ((Array.isArray(res) ? res : []) as ListedSkill[]).filter(
				(s) => s.is_active !== false && s.meta?.user_invocable !== false
			);
		}
	});
	const knowledge = useQuery({
		queryKey: ['chat-knowledge-suggest', q],
		enabled: active?.trigger === '#' && !isUrl(q),
		staleTime: 30_000,
		queryFn: async () => {
			const [bases, fileRes] = await Promise.all([
				searchKnowledgeBases(token, q || null).catch(() => null),
				searchKnowledgeFiles(token, q || null).catch(() => null)
			]);
			return [
				...((Array.isArray(bases?.items) ? bases.items : []) as any[]).map((b) => ({ ...b, type: 'collection' })),
				...((Array.isArray(fileRes?.items) ? fileRes.items : []) as any[]).map((f) => ({
					...f,
					type: 'file',
					name: f.filename
				}))
			] as ChatFile[];
		}
	});

	const suggestions: Suggestion[] = useMemo(() => {
		if (!active) return [];
		const query = active.query.toLowerCase();
		if (active.trigger === '/') {
			// Skills come first, unless only a command's name starts with what is typed, or is it.
			const named: Suggestion[] = commands
				.filter((c) => c.name.startsWith(query))
				.map((c) => ({ kind: 'command', key: `/${c.name}`, label: `/${c.name}`, detail: c.detail, command: c }));
			const found: Suggestion[] = (skills.data ?? [])
				.filter(
					(s) =>
						!picked.some((p) => p.id === s.id) &&
						[s.id, s.name, s.description ?? ''].some((v) => v.toLowerCase().includes(query))
				)
				.slice(0, 20)
				.map((s) => ({
					kind: 'skill',
					key: s.id,
					label: `/${s.id}`,
					detail: (s.description ?? '').split('\n')[0] || s.name,
					skill: { id: s.id, name: s.name }
				}));
			const exact = commands.some((c) => c.name === query);
			const skillNamed = found.some((s) => s.key.toLowerCase().startsWith(query));
			return exact || !skillNamed ? [...named, ...found] : [...found, ...named];
		}
		if (active.trigger === '@')
			return models
				.filter(
					// A local model that is not served is chosen in the picker, which offers to serve it (#1240).
					(m) =>
						!m.info?.meta?.hidden &&
						!notServed(m) &&
						(m.name.toLowerCase().includes(query) || m.id.toLowerCase().includes(query))
				)
				.slice(0, 20)
				.map((m) => ({ kind: 'model', key: m.id, label: m.name, detail: 'Model', model: m }));
		if (isUrl(active.query))
			return [
				{
					kind: 'web',
					key: active.query,
					label: active.query,
					detail: /youtube\.com|youtu\.be/.test(active.query) ? 'YouTube' : 'Web page',
					url: active.query
				}
			];
		return (knowledge.data ?? []).slice(0, 20).map((item) => ({
			kind: 'item',
			key: `${item.type}-${item.id}`,
			label: String(item.name ?? ''),
			detail: item.type === 'collection' ? 'Collection' : 'File',
			item
		}));
	}, [active, skills.data, picked, models, knowledge.data, commands]);

	useEffect(() => setSelected(null), [active?.trigger, active?.query]);
	// The list can shrink without the query changing (the knowledge search
	// answering after its debounce, the models list changing), so the selection
	// is kept within it (#623), as the channel composer's is (#256), and the
	// arrow keys step from what is highlighted.
	// A command is not highlighted for a bare "/": Enter would then run it unasked.
	const first = suggestions[0]?.kind === 'command' && !active?.query ? -1 : 0;
	const highlighted = Math.min(selected ?? first, suggestions.length - 1);

	// A trigger with nothing to offer says so in one row, once its list has loaded (STA-2), and
	// tells "none yet" from "none match" (STA-3, #1083). Escape closes it; Enter still sends.
	const emptyRow: ReactNode = (() => {
		// The commands are always there: beside them, a bare "/" still says there are no skills yet.
		const others = suggestions.some((s) => s.kind !== 'command');
		if (!active || others || (suggestions.length && active.query)) return null;
		const typed = active.query.trim();
		if (active.trigger === '/') {
			if (!skills.isSuccess || skills.isFetching) return null;
			if (typed && skills.data.length) return `No skills match “${typed}”`;
			if (skills.data.length) return 'Every skill is already picked';
			return (
				<>
					No skills yet.{' '}
					<Link
						to="/workspace/skills"
						className="text-brand underline underline-offset-2"
						onMouseDown={(e) => e.preventDefault()}
					>
						Create one in Workspace &gt; Skills
					</Link>
				</>
			);
		}
		if (active.trigger === '@') return typed ? `No models match “${typed}”` : 'No models yet';
		if (!knowledge.isSuccess || knowledge.isFetching || q !== active.query) return null;
		if (typed) return `No knowledge or files match “${typed}”`;
		return (
			<>
				No knowledge or files yet.{' '}
				<Link
					to="/workspace/knowledge"
					className="text-brand underline underline-offset-2"
					onMouseDown={(e) => e.preventDefault()}
				>
					Create one in Workspace &gt; Knowledge
				</Link>
			</>
		);
	})();

	// Committed now, so the caret is placed in this same task: placed a frame
	// later, a key typed before that frame went in at the old caret, and the
	// frame then moved the caret back in front of it. A dialog that just
	// closed (the input variables) hands focus back to what opened it after
	// this, so the frame takes it back, but only if it went: while the box
	// does not have focus, nothing can be typed into it.
	const place = (next: string, pos: number) => {
		flushSync(() => edit(next));
		area.current?.focus();
		area.current?.setSelectionRange(pos, pos);
		setCursor(pos);
		requestAnimationFrame(() => {
			if (!area.current || document.activeElement === area.current) return;
			area.current.focus();
			area.current.setSelectionRange(pos, pos);
		});
	};

	// A prompt goes in at the caret (or over the selection), as `/` put it in before skills took that key.
	const insertPrompt = async (prompt: Prompt) => {
		const el = area.current;
		const start = el ? el.selectionStart : text.length;
		const end = el ? el.selectionEnd : text.length;
		let content = fillPromptVariables(prompt.content, promptVariables(user));
		if (content.includes('{{CLIPBOARD}}')) {
			const clip = await navigator.clipboard.readText().catch(() => {
				toast.error('Failed to read clipboard contents');
				return '{{CLIPBOARD}}';
			});
			content = content.replaceAll('{{CLIPBOARD}}', clip.replaceAll('\r\n', '\n'));
		}
		const next = replaceCommand(text, start, end, content);
		place(next, start + content.length);
		const vars = extractInputVariables(content);
		if (Object.keys(vars).length) setVariables({ vars, text: next });
	};

	const pick = (s: Suggestion) => {
		if (!active) return;
		if (s.kind === 'command') {
			place(replaceCommand(text, active.start, cursor, ''), active.start);
			s.command.run();
			return;
		}
		place(replaceCommand(text, active.start, cursor, ''), active.start);
		if (s.kind === 'skill') setPicked((p) => (p.some((x) => x.id === s.skill.id) ? p : [...p, s.skill]));
		if (s.kind === 'item') onAddItem?.(s.item);
		if (s.kind === 'web') onAddWeb?.([s.url]);
		if (s.kind === 'model') onAtModel?.(s.model);
	};

	const uploading = files.some((f) => f.status === 'uploading');
	// Enter while an attachment is still uploading holds the send, and it goes
	// once every upload is done (Chat.svelte queued such a message instead).
	// It used to be ignored without a word: Send is disabled then, but Enter
	// was not. The hold is let go at once if the text changes, so a half-written
	// message is never sent, and if a held upload fails (and is dropped) or is
	// removed, so the message never goes without a file it was sent with.
	// `heldNow` is the hold as of this moment: a send or a cancel clears it at
	// once, so a release whose render is a step behind cannot send again.
	const [held, setHeldState] = useState<{ text: string; itemIds: string[] } | null>(null);
	const heldNow = useRef(held);
	const setHeld = (next: typeof held) => {
		heldNow.current = next;
		setHeldState(next);
	};
	const submit = () => {
		if (disabled) return;
		// A command typed whole and sent (the Send button, or Enter with the list closed).
		const typed = commands.find((c) => text.trim().toLowerCase() === `/${c.name}`);
		if (typed) {
			place('', 0);
			typed.run();
			return;
		}
		if (uploading) {
			setHeld({ text, itemIds: files.filter((f) => f.status === 'uploading').map((f) => String(f.itemId)) });
			return;
		}
		setHeld(null);
		if (onSubmit(skillTagPrefix(picked) + text, files)) {
			setPicked([]);
			// Kept until the server has answered (see `sent`), not emptied with the box.
			if (draftKey) {
				saveDraft(draftKey, text);
				sent.current = draftKey;
			}
			setText('');
			setCursor(0);
			area.current?.focus();
		}
	};
	const keeps = (h: { itemIds: string[] }) =>
		h.itemIds.every((itemId) => files.some((f) => String(f.itemId) === itemId));
	const release = useRef(() => {});
	release.current = () => {
		const h = heldNow.current;
		if (!h) return;
		setHeld(null);
		if (text === h.text && keeps(h)) submit();
	};
	// Not while the chat is loading (a reload in the same chat): the send waits for it.
	useEffect(() => {
		if (held && !uploading && !disabled) release.current();
	}, [held, uploading, disabled]);
	// Edited, or a held upload gone: let go at once, so "Sends when..." is not left showing.
	useEffect(() => {
		if (held && (text !== held.text || !keeps(held))) setHeld(null);
	});
	const status = held
		? { text: 'when the upload finishes', cancel: () => setHeld(null) }
		: waiting
			? { text: 'when the models load', cancel: () => onCancelWaiting?.() }
			: null;

	const sendSize = pill ? 'icon' : 'icon-sm';
	const sendButtons = (
		<>
			{generating && (
				<Tip content="Stop">
					<Button
						type="button"
						aria-label="Stop"
						onClick={onStop}
						size={sendSize}
						className={cn(pill && 'rounded-full')}
					>
						<Square className="size-4 fill-current" />
					</Button>
				</Tip>
			)}
			{(!generating || text.trim()) && (
				<Tip content="Send message">
					<Button
						type="button"
						aria-label="Send message"
						disabled={disabled || uploading || (!text.trim() && !files.length && !picked.length)}
						onClick={submit}
						size={sendSize}
						className={cn(pill && 'rounded-full')}
					>
						<ArrowUp className="size-4" />
					</Button>
				</Tip>
			)}
		</>
	);

	return (
		<div className={cn('mx-auto w-full px-2.5', pill ? 'pb-2' : 'pb-3', wide ? 'max-w-none' : 'max-w-3xl')}>
			{above}
			{queued.length > 0 && (
				<ul className="mb-1.5 flex flex-col gap-1" aria-label="Queued messages">
					{queued.map((qd) => (
						<li key={qd.id} className="bg-muted/50 flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs">
							<span className="text-muted-foreground">Queued</span>
							<span className="truncate">{splitSkillTags(qd.prompt).text}</span>
							<Button
								type="button"
								aria-label="Remove queued message"
								variant="ghost"
								size="icon-xs"
								className="ml-auto"
								onClick={() => onRemoveQueued(qd.id)}
							>
								<X className="size-3" />
							</Button>
						</li>
					))}
				</ul>
			)}
			{busy && (
				<div role="status" className="bg-muted/50 mb-1.5 flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs">
					<Loader2 aria-hidden className="size-3.5 animate-spin" />
					<span className="text-muted-foreground">{busy}</span>
				</div>
			)}
			{status && (
				<div role="status" className="bg-muted/50 mb-1.5 flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs">
					<span className="text-muted-foreground">Sends {status.text}</span>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={`Don't send ${status.text}`}
						className="ml-auto"
						onClick={status.cancel}
					>
						<X className="size-3" />
					</Button>
				</div>
			)}
			<div className="relative">
				<div className="absolute bottom-full left-0 z-30 mb-2 flex w-full max-w-md flex-col gap-1 empty:hidden">
					{active && suggestions.length > 0 && (
						<div
							role="listbox"
							aria-label="Suggestions"
							className="bg-popover max-h-72 w-full overflow-y-auto rounded-xl border p-1 shadow-lg"
						>
							{suggestions.map((s, i) => (
								<RowButton
									key={s.key}
									role="option"
									aria-selected={i === highlighted}
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => pick(s)}
									className={cn(
										'flex min-h-9 items-center gap-2 px-2 py-1.5 pointer-coarse:min-h-11',
										i === highlighted && 'bg-surface-3'
									)}
								>
									{s.kind === 'model' ? (
										<ModelRow model={s.model} />
									) : s.kind === 'skill' || s.kind === 'command' ? (
										<>
											<span className="shrink-0 font-mono">{s.label}</span>
											<span className="text-foreground-muted min-w-0 truncate" title={s.detail}>
												{s.detail}
											</span>
										</>
									) : (
										<>
											<span className="min-w-0 truncate" title={s.label}>
												{s.label}
											</span>
											<span className="text-foreground-muted ml-auto shrink-0 text-caption">{s.detail}</span>
										</>
									)}
								</RowButton>
							))}
						</div>
					)}
					{emptyRow && (
						<div role="status" className="bg-popover text-foreground-muted w-full rounded-xl border px-3 py-2">
							{emptyRow}
						</div>
					)}
				</div>
				<div
					data-composite-field
					className={cn('bg-surface-1 border-border-control border', pill ? 'rounded-3xl p-1' : 'rounded-2xl p-2')}
				>
					{atModel && (
						<div
							className={cn('text-muted-foreground mb-1 flex items-center gap-2 text-xs', pill ? 'px-3 pt-1' : 'px-1')}
						>
							<ProfileAvatar src={modelImage(atModel.id)} name={atModel.name} size="sm" className="size-4" />
							<span>
								Talking to <span className="text-foreground font-medium">{atModel.name}</span>
							</span>
							<Button
								type="button"
								aria-label="Stop talking to this model"
								variant="ghost"
								size="icon-xs"
								className="ml-auto"
								onClick={() => onAtModel?.(null)}
							>
								<X className="size-3.5" />
							</Button>
						</div>
					)}
					{picked.length > 0 && (
						<ul className={cn('mb-1 flex flex-wrap gap-1.5', pill && 'px-2 pt-2')} aria-label="Skills for this message">
							{picked.map((sk) => (
								<SkillChip key={sk.id} skill={sk} onRemove={() => setPicked((p) => p.filter((x) => x.id !== sk.id))} />
							))}
						</ul>
					)}
					{files.length > 0 && (
						<div className={cn('mb-1 flex flex-wrap gap-1.5', pill && 'px-2 pt-2')} aria-label="Attachments">
							{files.map((f) => (
								<FileChip key={String(f.itemId ?? f.id)} file={f} onRemove={() => onRemoveFile?.(String(f.itemId))} />
							))}
						</div>
					)}
					{/* One tree at both widths, so a phone turned on its side keeps the text and the focus. */}
					<div className="flex items-end gap-1">
						{add}
						<textarea
							ref={area}
							id="chat-input"
							aria-label="Message"
							rows={1}
							autoFocus
							disabled={disabled}
							value={text}
							placeholder={placeholder ?? (pill ? PLACEHOLDER_SHORT : PLACEHOLDER)}
							onChange={(e) => {
								edit(e.target.value);
								setCursor(e.target.selectionStart ?? e.target.value.length);
							}}
							onSelect={(e) => setCursor(e.currentTarget.selectionStart ?? 0)}
							onPaste={(e) => {
								const pasted = Array.from(e.clipboardData.files ?? []);
								if (pasted.length && onPasteFiles) {
									e.preventDefault();
									onPasteFiles(pasted);
									return;
								}
								const pastedText = e.clipboardData.getData('text/plain');
								if (onPasteText && pastedText.length > PASTED_TEXT_LIMIT) {
									e.preventDefault();
									onPasteText(new File([pastedText], `Pasted_Text_${Date.now()}.txt`, { type: 'text/plain' }));
								}
							}}
							onKeyDown={(e) => {
								if (active && suggestions.length) {
									if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
										e.preventDefault();
										setSelected(
											Math.max(0, Math.min(suggestions.length - 1, highlighted + (e.key === 'ArrowDown' ? 1 : -1)))
										);
										return;
									}
									if ((e.key === 'Enter' || e.key === 'Tab') && highlighted >= 0 && !e.nativeEvent.isComposing) {
										e.preventDefault();
										pick(suggestions[highlighted]);
										return;
									}
									if (e.key === 'Escape') {
										e.preventDefault();
										setDismissed(`${active.trigger}${active.start}`);
										return;
									}
								}
								if (active && emptyRow && e.key === 'Escape') {
									e.preventDefault();
									setDismissed(`${active.trigger}${active.start}`);
									return;
								}
								if (e.key !== 'Enter' || e.nativeEvent.isComposing || isTouch()) return;
								const send = ctrlEnter ? e.ctrlKey || e.metaKey : !e.shiftKey;
								if (send) {
									e.preventDefault();
									submit();
								}
							}}
							className={cn(
								'text-body max-h-72 min-w-0 flex-1 resize-none bg-transparent px-1 [field-sizing:content]',
								pill ? 'min-h-11 py-3' : 'min-h-7 py-1'
							)}
						/>
						<div className="flex shrink-0 items-center gap-1">{sendButtons}</div>
					</div>
				</div>
			</div>
			{!pill && below && <div className="flex min-w-0 items-center justify-end gap-1 px-1 pt-1.5">{below}</div>}
			<InputVariablesDialog
				variables={variables?.vars ?? null}
				onCancel={() => {
					setVariables(null);
					place(text, cursor);
				}}
				onSubmit={(values) => {
					const filled = replaceInputVariables(variables?.text ?? text, values);
					setVariables(null);
					place(filled, filled.length);
				}}
			/>
		</div>
	);
});
