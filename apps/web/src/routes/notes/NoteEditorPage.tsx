import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Editor } from '@tiptap/react';
import saveAs from 'file-saver';
import {
	ChevronLeft,
	Copy,
	Download,
	Link2,
	Lock,
	MessageSquare,
	MessageSquareQuote,
	MoreHorizontal,
	Pin,
	PinOff,
	Sparkles,
	Trash2
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { AccessControlModal } from '@/components/common/AccessControlModal';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { toastFailure } from '@/components/common/failureToast';
import { Gone, isNotFound } from '@/components/common/Gone';
import { LoadFailed } from '@/components/common/LoadFailed';
import type { EditorContentValue } from '@/components/common/RichTextEditor';
import { Spinner } from '@/components/common/Spinner';
import { Tip } from '@/components/common/Tip';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import type { AccessGrant } from '@/lib/access/accessGrants';
import { deleteNoteById, getNoteById, toggleNotePinnedStatusById, updateNoteById } from '@/lib/apis/notes';
import { generateOpenAIChatCompletion } from '@/lib/apis/openai';
import { inertHtml } from '@/lib/editor/inertHtml';
import { htmlToMarkdown } from '@/lib/editor/markdown';
import { useUserSettings } from '@/lib/settings/userSettings';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore, useDocumentTitle } from '@/lib/stores/configStore';
import { copyToClipboard } from '@/lib/utils';
import { FeatureGate } from '@/routes/common/FeatureGate';
import { initialModel } from '@/routes/playground/playgroundModel';
import { useSingleUser } from '@/routes/workspace/workspaceAccess';
import { askAboutNote, explainDraft } from './noteChat';
import {
	editorContent,
	isUntouchedNote,
	type NoteContent,
	type NoteOpenState,
	noteAccessProps,
	PINNED_NOTES_KEY,
	parseGeneratedTitle,
	safeFileName,
	saveNoteAccess,
	titlePrompt,
	wordCount
} from './notesModel';

// TipTap is large; only the note page loads it.
const RichTextEditor = lazy(() => import('@/components/common/RichTextEditor'));

const SAVE_DELAY = 500;

type Note = {
	id: string;
	title: string;
	user_id: string;
	write_access?: boolean;
	is_pinned?: boolean;
	access_grants?: AccessGrant[];
	data?: { content?: Partial<NoteContent> } | null;
	updated_at?: number;
};

/** Where the note's autosave stands (FBK-1): nothing sent yet, sending, stored, or refused. */
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed';

type Pending = { title: string; content: NoteContent | null };

/**
 * A debounced save of the note's title and body. Every edit restarts the
 * timer; `flush` sends a pending save at once (used when leaving the page, so
 * the last keystrokes are not lost -- the Svelte editor's timer simply died
 * with the component), and so does the page going away (a reload, a closed
 * tab), with keepalive so the save outlives the page (#675). Only the fields
 * edited here are sent: the server merges `data`, so attachments stay as they
 * are. `access_grants` is deliberately omitted; that leaves sharing untouched
 * only because routers/notes.py was patched to skip grants the client didn't send (docs/history/bug-review-2026-09-27.md
 * H1) -- before that, every autosave cleared them.
 *
 * `status` says where the save stands (#1037). A refused save keeps what it
 * carried, merged under any edit made since, so `retry` (or the next edit, or
 * leaving the page) sends it again; it says so in a toast with the server's
 * words behind Details (FBK-4).
 */
export function useNoteSaver(id: string) {
	const token = useAuthStore((s) => s.token) ?? '';
	const queryClient = useQueryClient();
	const pending = useRef<Pending | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [status, setStatus] = useState<SaveStatus>('idle');
	// The failure toast, taken down once a save gets through.
	const failure = useRef<string | number | null>(null);

	const send = useCallback(
		async (keepalive = false) => {
			const p = pending.current;
			pending.current = null;
			if (timer.current) clearTimeout(timer.current);
			timer.current = null;
			if (!p) return;
			setStatus('saving');
			try {
				await updateNoteById(
					token,
					id,
					{ title: p.title.trim() || 'Untitled', data: p.content ? { content: p.content } : {} },
					keepalive
				);
				setStatus(pending.current ? 'saving' : 'saved');
				if (failure.current !== null) toast.dismiss(failure.current);
				failure.current = null;
			} catch (error) {
				const later = pending.current as Pending | null;
				pending.current = later ? { title: later.title, content: later.content ?? p.content } : p;
				setStatus('failed');
				if (failure.current !== null) toast.dismiss(failure.current);
				failure.current = toastFailure(
					"Couldn't save the note. Your changes are still here: choose Retry next to the title.",
					error
				);
			}
			queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
			queryClient.invalidateQueries({ queryKey: PINNED_NOTES_KEY });
		},
		[token, id, queryClient]
	);

	const schedule = useCallback(
		(title: string, content: NoteContent | null) => {
			pending.current = { title, content: content ?? pending.current?.content ?? null };
			if (timer.current) clearTimeout(timer.current);
			timer.current = setTimeout(() => void send(), SAVE_DELAY);
		},
		[send]
	);

	useEffect(() => {
		const onPageHide = () => void send(true);
		window.addEventListener('pagehide', onPageHide);
		return () => {
			window.removeEventListener('pagehide', onPageHide);
			void send();
		};
	}, [send]);
	return { schedule, flush: () => send(), retry: () => send(), status };
}

/**
 * Deletes a note New note made and nobody used (S6-D4), if the server's copy
 * agrees: still untitled and empty, and not saved since it was first loaded
 * (another tab or the desktop app may have written in it). A failed read or
 * delete leaves the note.
 */
async function discardUntouched(token: string, id: string, first: { updated_at?: number }) {
	try {
		const now = (await getNoteById(token, id)) as Note | null;
		if (!now || !isUntouchedNote(now) || now.updated_at !== first.updated_at) return;
		await deleteNoteById(token, id);
	} catch {
		// Left in place: an empty note in the list is the lesser harm.
	}
}

/** The save status beside the title, at every width (FBK-1, #1037): Saving…, Saved, or Not saved with Retry. */
export function SaveState({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
	return (
		<span aria-live="polite" className="text-foreground-muted flex shrink-0 items-center gap-1 text-caption">
			{status === 'failed' ? (
				<>
					<span className="text-danger">Not saved</span>
					<Button type="button" variant="ghost" size="xs" onClick={onRetry}>
						Retry
					</Button>
				</>
			) : status === 'saving' ? (
				'Saving…'
			) : status === 'saved' ? (
				'Saved'
			) : null}
		</span>
	);
}

/**
 * Ports routes/(app)/notes/[id] and components/notes/NoteEditor.svelte: the
 * title (with AI title generation), the rich-text body, autosave, word and
 * character counts, and the note's menu -- download, copy, pin, access,
 * delete. Read-only for someone without write access.
 *
 * Not yet (they depend on Phase 10's chat): the note's chat panel, voice
 * recording, attachments and Enhance. Nor is live collaboration: two tabs
 * editing the same note do not merge as they type; the last save wins.
 */
function NoteEditor() {
	const { id = '' } = useParams();
	const token = useAuthStore((s) => s.token) ?? '';
	const user = useAuthStore((s) => s.user);
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const location = useLocation();
	const singleUser = useSingleUser();
	const defaults = useConfigStore((s) => s.config?.default_models as string | undefined);
	const { settings } = useUserSettings();
	const note = useQuery({
		queryKey: ['notes', 'item', id],
		queryFn: () => getNoteById(token, id) as Promise<Note>,
		retry: false,
		staleTime: Infinity,
		gcTime: 0
	});
	const { schedule, flush, retry, status } = useNoteSaver(id);
	const [title, setTitle] = useState('');
	const [text, setText] = useState('');
	const [generating, setGenerating] = useState(false);
	const [showAccess, setShowAccess] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const latest = useRef<NoteContent | null>(null);
	const titleInput = useRef<HTMLInputElement>(null);
	// The editor, for Explain in a new chat: it keeps its selection while the menu has focus.
	const editorRef = useRef<Editor | null>(null);
	const [hasSelection, setHasSelection] = useState(false);
	const onEditorReady = useCallback((editor: Editor) => {
		editorRef.current = editor;
		editor.on('selectionUpdate', () => setHasSelection(!editor.state.selection.empty));
	}, []);
	const gone = note.isError && isNotFound(note.error);
	useDocumentTitle(gone ? 'Note not found' : title || 'Note');

	// S6-D4: a note "New note" just made is opened on its title, and deleted on the
	// way out if nothing was ever done with it. Only that note, only on this visit:
	// the flag is taken out of the history entry, so a reload or Back never counts.
	// The note as first loaded is kept per id, so leaving it for another note (the
	// same page, a new id) still finds it, and the server's copy is read again
	// before the delete: another tab may have written in it since.
	const fresh = useRef(new Set<string>());
	if ((location.state as NoteOpenState | null)?.fresh === true) fresh.current.add(id);
	const firstLoaded = useRef(new Map<string, Note>());
	if (note.data && fresh.current.has(note.data.id) && !firstLoaded.current.has(note.data.id))
		firstLoaded.current.set(note.data.id, note.data);
	const edited = useRef(false);
	const leave = useRef({ token, queryClient });
	leave.current = { token, queryClient };
	useEffect(() => {
		if ((location.state as NoteOpenState | null)?.fresh)
			navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
	}, [location.state, location.pathname, location.search, navigate]);
	useEffect(() => {
		edited.current = false;
		return () => {
			// Not loaded yet (or React's development double mount): nothing to judge, so nothing is deleted.
			const first = firstLoaded.current.get(id);
			if (!first) return;
			fresh.current.delete(id);
			firstLoaded.current.delete(id);
			if (edited.current || !isUntouchedNote(first)) return;
			const { token: t, queryClient: qc } = leave.current;
			// Silent: the note was never more than a click on New note.
			void discardUntouched(t, id, first).then(() => qc.invalidateQueries({ queryKey: ['notes'] }));
		};
	}, [id]);

	// Seed the title and body from the server once per note, during render
	// rather than in an effect: an effect left a frame with an empty title
	// that a fast edit could land in and then be overwritten, and re-ran on
	// every cache write -- pinning or changing access wrote the note as first
	// loaded back into the cache, reverting an unsaved title edit (and the
	// next autosave then sent the old title).
	const [seededId, setSeededId] = useState<string | null>(null);
	if (note.data && seededId !== note.data.id) {
		setSeededId(note.data.id);
		setTitle(note.data.title ?? '');
		setText(note.data.data?.content?.md ?? '');
	}
	const seeded = seededId === id;
	useEffect(() => {
		if (!seeded || !fresh.current.has(id)) return;
		titleInput.current?.focus();
		titleInput.current?.select();
	}, [seeded, id]);

	if (note.isError) {
		return gone ? (
			<Gone
				level={2}
				title="This note no longer exists"
				description="It may have been deleted, or the link may be mistyped."
				actions={
					<Button asChild>
						<Link to="/notes">Back to notes</Link>
					</Button>
				}
			/>
		) : (
			<LoadFailed what="the note" error={note.error} onRetry={() => note.refetch()} retrying={note.isFetching} />
		);
	}
	if (!note.data) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<Spinner className="size-5" />
			</div>
		);
	}
	const n = note.data;
	const editable = n.write_access !== false;

	const onContent = (v: EditorContentValue) => {
		edited.current = true;
		latest.current = v;
		setText(v.md);
		schedule(title, v);
	};
	const onTitle = (value: string) => {
		edited.current = true;
		setTitle(value);
		schedule(value, null);
	};
	const md = () => latest.current?.md ?? n.data?.content?.md ?? '';

	const generateTitle = async () => {
		const model = initialModel(settings?.models, defaults);
		if (!model) return void toast.error('Choose a model in Settings first, then generate a title.');
		setGenerating(true);
		const res = await generateOpenAIChatCompletion(token, {
			model,
			stream: false,
			messages: [{ role: 'user', content: titlePrompt(md()) }]
		}).catch((e) => void toastFailure("Couldn't generate a title.", e));
		setGenerating(false);
		const generated = parseGeneratedTitle(res?.choices?.[0]?.message?.content ?? '');
		if (generated) onTitle(generated);
		else if (res) toast.error("Couldn't generate a title: the model's reply had none.");
	};
	const askInNewChat = (draft?: string) => {
		// Using the note: a new one is kept.
		edited.current = true;
		const { to, options } = askAboutNote(n.id, draft);
		navigate(to, options);
	};
	const explainSelection = () => {
		const editor = editorRef.current;
		if (!editor || editor.state.selection.empty) return;
		const html = inertHtml(editor.state.selection.content().content, editor.schema);
		const selected = htmlToMarkdown(html).trim();
		if (selected) askInNewChat(explainDraft(selected));
	};
	const download = (ext: 'md' | 'txt') =>
		saveAs(new Blob([md()], { type: ext === 'md' ? 'text/markdown' : 'text/plain' }), safeFileName(title, ext));
	const copy = async (value: string, ok: string) =>
		(await copyToClipboard(value))
			? toast.success(ok)
			: toast.error("Couldn't copy: the browser blocked clipboard access");
	const togglePin = async () => {
		// Pinning, sharing or copying the link is using the note: a new one is kept.
		edited.current = true;
		try {
			await toggleNotePinnedStatusById(token, n.id);
			// Only a note still cached: another account may have signed in meanwhile.
			queryClient.setQueryData<typeof n>(['notes', 'item', id], (old) => old && { ...old, is_pinned: !n.is_pinned });
			toast.success(n.is_pinned ? 'Note unpinned' : 'Note pinned');
		} catch (error) {
			toastFailure(n.is_pinned ? "Couldn't unpin the note." : "Couldn't pin the note.", error);
		}
		queryClient.invalidateQueries({ queryKey: PINNED_NOTES_KEY });
	};
	const remove = async () => {
		try {
			await deleteNoteById(token, n.id);
		} catch (error) {
			return void toastFailure("Couldn't delete the note.", error);
		}
		// Deleted on purpose: nothing for the way out to discard.
		firstLoaded.current.delete(n.id);
		toast.success('Note deleted');
		await queryClient.invalidateQueries({ queryKey: ['notes'] });
		queryClient.invalidateQueries({ queryKey: PINNED_NOTES_KEY });
		navigate('/notes');
	};

	return (
		<div className="flex h-full min-h-0 w-full flex-col">
			<ConfirmDialog
				open={confirmDelete}
				onOpenChange={setConfirmDelete}
				title={`Delete “${title || 'Untitled'}”?`}
				confirmLabel="Delete note"
				destructive
				onConfirm={remove}
			>
				The note and its text are deleted. It can't be undone.
			</ConfirmDialog>
			{editable && !singleUser && (
				<AccessControlModal
					open={showAccess}
					onOpenChange={setShowAccess}
					accessGrants={n.access_grants ?? []}
					onChange={(grants) => {
						edited.current = true;
						return saveNoteAccess(queryClient, token, n.id, grants);
					}}
					{...noteAccessProps(user)}
				/>
			)}

			{/* The page's own header: on a phone, toasts start below it (FBK-2). */}
			<div data-page-top="" className="flex shrink-0 items-center gap-1 px-2.5 pt-2 pb-1">
				{/* Beside it, not below: below, it covered the toolbar's first tools. */}
				<Tip content="Back to notes" side="left">
					<Button asChild variant="ghost" size="icon-sm">
						<Link to="/notes" onClick={() => void flush()} aria-label="Back to notes">
							<ChevronLeft className="size-4" />
						</Link>
					</Button>
				</Tip>
				<Input
					variant="bare"
					ref={titleInput}
					className="h-auto flex-1 text-lg"
					aria-label="Title"
					placeholder={generating ? 'Generating...' : 'Title'}
					value={generating ? '' : title}
					readOnly={!editable}
					onChange={(e) => onTitle(e.target.value)}
				/>
				{editable && <SaveState status={status} onRetry={() => void retry()} />}
				{editable && (
					<Tip content="Generate title">
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label="Generate title"
							disabled={generating}
							onClick={generateTitle}
						>
							{generating ? <Spinner className="size-4" /> : <Sparkles className="size-4" />}
						</Button>
					</Tip>
				)}
				<DropdownMenu>
					<Tip content="More">
						<DropdownMenuTrigger asChild>
							<Button type="button" variant="ghost" size="icon-sm" aria-label="Note menu">
								<MoreHorizontal className="size-4" />
							</Button>
						</DropdownMenuTrigger>
					</Tip>
					<DropdownMenuContent align="end" className="min-w-52">
						<DropdownMenuItem onSelect={() => askInNewChat()}>
							<MessageSquare /> Ask in a new chat
						</DropdownMenuItem>
						<DropdownMenuItem disabled={!hasSelection} onSelect={explainSelection}>
							<MessageSquareQuote /> Explain in a new chat
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={() => download('md')}>
							<Download /> Download (.md)
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => download('txt')}>
							<Download /> Download (.txt)
						</DropdownMenuItem>
						<DropdownMenuItem
							onSelect={() => {
								edited.current = true;
								void copy(`${window.location.origin}/notes/${n.id}`, 'Copied link to clipboard');
							}}
						>
							<Link2 /> Copy link
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => copy(md(), 'Copied to clipboard')}>
							<Copy /> Copy to clipboard
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={togglePin}>
							{n.is_pinned ? (
								<>
									<PinOff /> Unpin
								</>
							) : (
								<>
									<Pin /> Pin to sidebar
								</>
							)}
						</DropdownMenuItem>
						{editable && !singleUser && (
							<DropdownMenuItem onSelect={() => setShowAccess(true)}>
								<Lock /> Access
							</DropdownMenuItem>
						)}
						{editable && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
									<Trash2 /> Delete
								</DropdownMenuItem>
							</>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>

			<div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-2 md:px-8">
				{!editable && <div className="text-muted-foreground mb-2 text-xs">Read only</div>}
				<Suspense fallback={<Spinner className="m-auto size-5" />}>
					<RichTextEditor
						content={editorContent(n.data?.content)}
						contentKey={n.id}
						onChange={onContent}
						editable={editable}
						ariaLabel="Note content"
						onReady={onEditorReady}
					/>
				</Suspense>
			</div>
			<div className="text-muted-foreground shrink-0 px-4 pb-2 text-right text-caption md:px-8">
				{wordCount(text)} words · {text.length} characters
			</div>
		</div>
	);
}

export function NoteEditorPage() {
	return (
		<FeatureGate feature="notes">
			<NoteEditor />
		</FeatureGate>
	);
}
