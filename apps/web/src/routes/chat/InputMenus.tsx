import { useQuery } from '@tanstack/react-query';
import {
	BookOpen,
	Camera,
	Code2,
	Globe,
	Image as ImageIcon,
	Link,
	type LucideIcon,
	MessageSquare,
	NotebookText,
	Plus,
	Search,
	SquareSlash,
	Upload,
	Wrench
} from 'lucide-react';
import { useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router';
import { AttachWebpageDialog } from '@/components/common/AttachWebpageDialog';
import { Spinner } from '@/components/common/Spinner';
import { Tip } from '@/components/common/Tip';
import { useMediaQuery } from '@/components/layout/SidePanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { getChatListBySearchText } from '@/lib/apis/chats';
import { searchKnowledgeBases, searchKnowledgeFiles } from '@/lib/apis/knowledge';
import { searchNotes } from '@/lib/apis/notes';
import { getPrompts } from '@/lib/apis/prompts';
import { type FeatureButtons, type Switches, switchesDiffer } from '@/lib/chat/attachments';
import type { ChatFile } from '@/lib/chat/history';
import { useAuthStore } from '@/lib/stores/authStore';
import { cn } from '@/lib/utils';
import { useDebouncedValue } from '@/lib/utils/useDebouncedValue';
import { routePaths } from '@/routes/routePaths';
import type { Prompt } from './ChatInput';
import type { AttachOptions } from './useAttachments';

type PickKind = 'knowledge' | 'notes' | 'chats';

/** Knowledge bases and their files, notes, or chats, searchable, added by reference (InputMenu/Knowledge, Notes, Chats.svelte). */
function AttachPicker({
	kind,
	onClose,
	onPick
}: {
	kind: PickKind | null;
	onClose: () => void;
	onPick: (item: ChatFile) => void;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const [query, setQuery] = useState('');
	const q = useDebouncedValue(query.trim(), 250);
	const results = useQuery({
		queryKey: ['attach-picker', kind, q],
		enabled: Boolean(kind),
		queryFn: async (): Promise<ChatFile[]> => {
			if (kind === 'knowledge') {
				const [bases, files] = await Promise.all([
					searchKnowledgeBases(token, q || null).catch(() => null),
					searchKnowledgeFiles(token, q || null).catch(() => null)
				]);
				return [
					...((Array.isArray(bases?.items) ? bases.items : []) as any[]).map((b) => ({
						...b,
						type: 'collection',
						description: 'Collection'
					})),
					...((Array.isArray(files?.items) ? files.items : []) as any[]).map((f) => ({
						...f,
						type: 'file',
						name: f.filename,
						description: f.collection?.name ?? 'File'
					}))
				];
			}
			if (kind === 'notes') {
				const notes = (await searchNotes(token, q || null).catch(() => null))?.items;
				return ((Array.isArray(notes) ? notes : []) as any[]).map((n) => ({
					id: n.id,
					name: n.title,
					type: 'note',
					description: 'Note'
				}));
			}
			const chats = await getChatListBySearchText(token, q || '', 1).catch(() => []);
			return ((Array.isArray(chats) ? chats : []) as any[]).map((c) => ({
				id: c.id,
				name: c.title,
				type: 'chat',
				collection_name: '',
				description: 'Chat'
			}));
		}
	});
	const title = kind === 'knowledge' ? 'Attach knowledge' : kind === 'notes' ? 'Attach notes' : 'Reference chats';
	return (
		<Dialog open={Boolean(kind)} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-w-md p-3">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription className="sr-only">Search and choose what to attach</DialogDescription>
				</DialogHeader>
				<div className="relative">
					<Search className="text-muted-foreground absolute top-2.5 left-2.5 size-4" />
					<Input
						autoFocus
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Search"
						aria-label={`Search ${kind ?? ''}`}
						className="pl-8"
					/>
				</div>
				<div className="max-h-80 overflow-y-auto" role="listbox" aria-label={title}>
					{results.isLoading ? (
						<div className="flex justify-center py-6">
							<Spinner className="size-4" />
						</div>
					) : !results.data?.length ? (
						<p className="text-muted-foreground py-6 text-center text-sm">No results found</p>
					) : (
						results.data.map((item) => (
							<Button
								key={`${item.type}-${item.id}`}
								type="button"
								role="option"
								aria-selected={false}
								variant="ghost"
								className="w-full justify-between"
								onClick={() => {
									onPick(item);
									onClose();
								}}
							>
								<span className="truncate">{String(item.name ?? '')}</span>
								<span className="text-muted-foreground shrink-0 text-xs">{String(item.description ?? '')}</span>
							</Button>
						))
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

/**
 * The user's saved prompts, searchable by title or command (docs/plans/skills.md,
 * Phase 1): `/` in the chat box offers skills now, so a prompt is picked here,
 * and the chat box puts its text in at the caret (`ChatInputHandle.insertPrompt`).
 */
function PromptPicker({
	open,
	onClose,
	onPick
}: {
	open: boolean;
	onClose: () => void;
	onPick: (prompt: Prompt) => void;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const [query, setQuery] = useState('');
	const prompts = useQuery({
		queryKey: ['prompts-all'],
		enabled: open,
		staleTime: 60_000,
		retry: false,
		queryFn: async () => {
			const res = await getPrompts(token);
			return (Array.isArray(res) ? res : []) as Prompt[];
		}
	});
	const q = query.trim().toLowerCase();
	const command = (p: Prompt) => p.command.replace(/^\//, '');
	const shown = (prompts.data ?? []).filter(
		(p) => command(p).toLowerCase().includes(q) || (p.title ?? p.name ?? '').toLowerCase().includes(q)
	);
	const close = () => {
		setQuery('');
		onClose();
	};
	return (
		<Dialog open={open} onOpenChange={(o) => !o && close()}>
			<DialogContent className="max-w-md p-3">
				<DialogHeader>
					<DialogTitle>Insert prompt</DialogTitle>
					<DialogDescription className="sr-only">
						Search your saved prompts and put one in the message
					</DialogDescription>
				</DialogHeader>
				<div className="relative">
					<Search className="text-muted-foreground absolute top-2.5 left-2.5 size-4" />
					<Input
						autoFocus
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Search"
						aria-label="Search prompts"
						className="pl-8"
					/>
				</div>
				<div className="max-h-80 overflow-y-auto" role="listbox" aria-label="Prompts">
					{prompts.isLoading ? (
						<div className="flex justify-center py-6">
							<Spinner className="size-4" />
						</div>
					) : prompts.isError ? (
						<div role="alert" className="flex flex-col items-center gap-2 py-6 text-center text-sm">
							<p>Couldn&apos;t load your prompts.</p>
							<Button type="button" variant="outline" size="sm" onClick={() => void prompts.refetch()}>
								Try again
							</Button>
						</div>
					) : !prompts.data?.length ? (
						<p className="text-muted-foreground py-6 text-center text-sm">
							No saved prompts yet.{' '}
							<RouterLink to={routePaths.workspacePrompts} className="text-brand underline underline-offset-2">
								Create one in Workspace &gt; Prompts
							</RouterLink>
						</p>
					) : !shown.length ? (
						<p className="text-muted-foreground py-6 text-center text-sm">No prompts match “{query.trim()}”</p>
					) : (
						shown.map((p) => (
							<Button
								key={p.command}
								type="button"
								role="option"
								aria-selected={false}
								variant="ghost"
								className="w-full justify-start gap-2"
								onClick={() => {
									close();
									onPick(p);
								}}
							>
								<span className="shrink-0 font-mono">/{command(p)}</span>
								<span className="text-muted-foreground min-w-0 truncate">{p.title ?? p.name ?? ''}</span>
							</Button>
						))
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

type AttachProps = {
	onFiles: (files: File[], opts?: AttachOptions) => void;
	onWeb: (urls: string[]) => void;
	onItem: (item: ChatFile) => void;
	canUpload: boolean;
	canWeb: boolean;
	notesEnabled: boolean;
	/** Insert prompt: a saved prompt picked here goes into the message. Left out, the item is not shown. */
	onPrompt?: (prompt: Prompt) => void;
};

/**
 * What can be attached, with the file inputs and dialogs it needs: the
 * composer's + menu and the phone's sheet offer the same things. The
 * page renders `elements` outside the menu, which closes before they are used.
 */
export function useAttach({ onFiles, onWeb, onItem, onPrompt }: AttachProps) {
	const input = useRef<HTMLInputElement>(null);
	const camera = useRef<HTMLInputElement>(null);
	const touch = useMediaQuery('(pointer: coarse)');
	const [web, setWeb] = useState(false);
	const [prompting, setPrompting] = useState(false);
	const [picker, setPicker] = useState<PickKind | null>(null);
	const elements = (
		<>
			<input
				ref={input}
				type="file"
				multiple
				hidden
				aria-label="Upload files"
				onChange={(e) => {
					onFiles(Array.from(e.target.files ?? []));
					e.target.value = '';
				}}
			/>
			{touch && (
				<input
					ref={camera}
					type="file"
					accept="image/*"
					capture="environment"
					hidden
					aria-label="Take photo"
					onChange={(e) => {
						onFiles(Array.from(e.target.files ?? []), { photo: true });
						e.target.value = '';
					}}
				/>
			)}
			<AttachWebpageDialog open={web} onOpenChange={setWeb} onSubmit={onWeb} />
			{onPrompt && <PromptPicker open={prompting} onClose={() => setPrompting(false)} onPick={onPrompt} />}
			<AttachPicker kind={picker} onClose={() => setPicker(null)} onPick={onItem} />
		</>
	);
	return {
		elements,
		/** Null without a touch screen, where there is no camera to open. */
		takePhoto: touch ? () => camera.current?.click() : null,
		upload: () => input.current?.click(),
		webPage: () => setWeb(true),
		pick: setPicker,
		insertPrompt: onPrompt ? () => setPrompting(true) : null
	};
}
export type Attach = ReturnType<typeof useAttach>;

/** The menu items for what is already in the app: knowledge, notes, chats and saved prompts. */
export function LibraryItems({ attach, notesEnabled }: { attach: Attach; notesEnabled: boolean }) {
	return (
		<>
			<DropdownMenuItem onSelect={() => attach.pick('knowledge')}>
				<BookOpen /> Attach knowledge
			</DropdownMenuItem>
			{notesEnabled && (
				<DropdownMenuItem onSelect={() => attach.pick('notes')}>
					<NotebookText /> Attach notes
				</DropdownMenuItem>
			)}
			<DropdownMenuItem onSelect={() => attach.pick('chats')}>
				<MessageSquare /> Reference chats
			</DropdownMenuItem>
			{attach.insertPrompt && (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={attach.insertPrompt}>
						<SquareSlash /> Insert prompt
					</DropdownMenuItem>
				</>
			)}
		</>
	);
}

/** What the server and the person's permissions allow to be attached. */
export type AttachAllowed = Pick<AttachProps, 'canUpload' | 'canWeb' | 'notesEnabled'>;

export type Toggles = { webSearch: boolean; imageGeneration: boolean; codeInterpreter: boolean };
type Tool = { id: string; name: string; meta?: { description?: string } };

export type ToolsProps = {
	tools: Tool[];
	toolIds: string[];
	onToolIds: (ids: string[]) => void;
	buttons: FeatureButtons;
	toggles: Toggles;
	onToggles: (t: Toggles) => void;
	/** What the chat's switches started as: only what differs from it is counted. */
	defaults: Switches;
};

/** The switchable features the server, the person's permissions and every chosen model allow. */
export function offeredFeatures(buttons: FeatureButtons) {
	const all: { key: keyof Toggles; label: string; Icon: LucideIcon }[] = [
		{ key: 'webSearch', label: 'Web search', Icon: Globe },
		{ key: 'imageGeneration', label: 'Image', Icon: ImageIcon },
		{ key: 'codeInterpreter', label: 'Code interpreter', Icon: Code2 }
	];
	return all.filter(({ key }) => buttons[key]);
}

/** The tools that are on and still exist: a chat can hold the id of one since deleted, which no menu lists. */
export const toolsOn = ({ tools, toolIds }: Pick<ToolsProps, 'tools' | 'toolIds'>) =>
	toolIds.filter((id) => tools.some((t) => t.id === id));

/** How many of the features and tools on offer are not as the chat started them, on or off. */
export function switchesChanged({
	tools,
	toolIds,
	buttons,
	toggles,
	defaults
}: Omit<ToolsProps, 'onToolIds' | 'onToggles'>) {
	const offered = (s: Switches): Switches => ({
		toggles: {
			webSearch: buttons.webSearch && s.toggles.webSearch,
			imageGeneration: buttons.imageGeneration && s.toggles.imageGeneration,
			codeInterpreter: buttons.codeInterpreter && s.toggles.codeInterpreter
		},
		toolIds: toolsOn({ tools, toolIds: s.toolIds })
	});
	return switchesDiffer(offered({ toggles, toolIds }), offered(defaults));
}

/** The + button's name: what it does, then what its badge counts, in words. */
export const addName = (changed: number, ...more: (string | null)[]) =>
	['Add to message', changed > 0 && `${changed} changed from the default`, ...more].filter(Boolean).join(', ');

/** A menu item to check for each tool, with a search over a long list. The menu stays open as they are checked. */
export function ToolSwitches({ tools, toolIds, onToolIds }: Pick<ToolsProps, 'tools' | 'toolIds' | 'onToolIds'>) {
	const [toolQuery, setToolQuery] = useState('');
	const shown = tools.filter((t) => t.name.toLowerCase().includes(toolQuery.toLowerCase()));
	const field = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const firstTool = () => list.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]');
	return (
		<>
			{tools.length > 6 && (
				<Input
					ref={field}
					value={toolQuery}
					onChange={(e) => setToolQuery(e.target.value)}
					// The menu's own keys (type to find, Home, End) would take what is typed: only Escape goes on to it.
					onKeyDown={(e) => {
						if (e.key === 'Escape') return;
						e.stopPropagation();
						if (e.key !== 'ArrowDown') return;
						e.preventDefault();
						firstTool()?.focus();
					}}
					placeholder="Search tools"
					aria-label="Search tools"
					className="mx-1 mb-1 h-7 w-[calc(100%-0.5rem)]"
				/>
			)}
			<DropdownMenuGroup
				ref={list}
				aria-label="Tools"
				className="max-h-56 overflow-y-auto"
				// The menu moves between its items alone: up from the first is how the keyboard reaches the search.
				onKeyDownCapture={(e) => {
					if (e.key !== 'ArrowUp' || !field.current || document.activeElement !== firstTool()) return;
					e.preventDefault();
					e.stopPropagation();
					field.current.focus();
				}}
			>
				{shown.map((t) => (
					<DropdownMenuCheckboxItem
						key={t.id}
						checked={toolIds.includes(t.id)}
						onCheckedChange={(v) => onToolIds(v ? [...toolIds, t.id] : toolIds.filter((x) => x !== t.id))}
						onSelect={(e) => e.preventDefault()}
					>
						<span className="min-w-0 truncate" title={t.meta?.description}>
							{t.name}
						</span>
					</DropdownMenuCheckboxItem>
				))}
				{!shown.length && <p className="text-muted-foreground px-2 py-2 text-xs">No tools found</p>}
			</DropdownMenuGroup>
		</>
	);
}

/**
 * The composer's one menu, behind + (MessageInput/InputMenu.svelte and
 * IntegrationsMenu.svelte): what to attach, the features to switch (each shown
 * only when the server, the person's permissions and every chosen model allow
 * it) and the tools. Its badge counts only what differs from how the chat's
 * model starts. A phone has the same in a sheet (`ComposerSheet`).
 */
export function AddMenu({
	attach,
	allowed: { canUpload, canWeb, notesEnabled },
	tools: toolsProps
}: {
	/** `useAttach`, with its elements rendered by the page: they outlive this menu. */
	attach: Attach;
	allowed: AttachAllowed;
	tools: ToolsProps;
}) {
	const { tools, toolIds, onToolIds, buttons, toggles, onToggles } = toolsProps;
	const features = offeredFeatures(buttons);
	const changed = switchesChanged(toolsProps);
	const on = toolsOn(toolsProps).length;
	return (
		<DropdownMenu>
			<Tip content="Add to message">
				<DropdownMenuTrigger asChild>
					<Button
						type="button"
						aria-label={addName(changed)}
						variant="ghost"
						size={changed > 0 ? 'sm' : 'icon-sm'}
						className={cn(changed > 0 && 'px-1.5')}
					>
						<Plus aria-hidden className="size-4" />
						{changed > 0 && (
							<Badge variant="secondary" data-numeric>
								{changed}
							</Badge>
						)}
					</Button>
				</DropdownMenuTrigger>
			</Tip>
			<DropdownMenuContent align="start" side="top" className="w-60">
				{attach.takePhoto && (
					<DropdownMenuItem disabled={!canUpload} onSelect={attach.takePhoto}>
						<Camera /> Take photo
					</DropdownMenuItem>
				)}
				<DropdownMenuItem disabled={!canUpload} onSelect={attach.upload}>
					<Upload /> Upload files
				</DropdownMenuItem>
				<DropdownMenuItem disabled={!canWeb} onSelect={attach.webPage}>
					<Link /> Attach a web page
				</DropdownMenuItem>
				<LibraryItems attach={attach} notesEnabled={notesEnabled} />
				{(features.length > 0 || tools.length > 0) && <DropdownMenuSeparator />}
				{features.map(({ key, label, Icon }) => (
					<DropdownMenuCheckboxItem
						key={key}
						checked={toggles[key]}
						onCheckedChange={(v) => onToggles({ ...toggles, [key]: v })}
						onSelect={(e) => e.preventDefault()}
					>
						<Icon /> {label}
					</DropdownMenuCheckboxItem>
				))}
				{tools.length > 0 && (
					<DropdownMenuSub>
						<DropdownMenuSubTrigger>
							<Wrench /> Tools
							{on > 0 && <span className="text-foreground-muted ml-auto">{on} on</span>}
						</DropdownMenuSubTrigger>
						<DropdownMenuSubContent className="w-60">
							<ToolSwitches tools={tools} toolIds={toolIds} onToolIds={onToolIds} />
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
