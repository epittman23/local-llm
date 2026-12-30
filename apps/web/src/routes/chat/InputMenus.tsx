import { useQuery } from '@tanstack/react-query';
import {
	BookOpen,
	Camera,
	Code2,
	Globe,
	Image as ImageIcon,
	Link,
	MessageSquare,
	NotebookText,
	Plus,
	Search,
	Settings2,
	SquareSlash,
	Upload,
	Wrench
} from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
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
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { getChatListBySearchText } from '@/lib/apis/chats';
import { searchKnowledgeBases, searchKnowledgeFiles } from '@/lib/apis/knowledge';
import { searchNotes } from '@/lib/apis/notes';
import { getPrompts } from '@/lib/apis/prompts';
import type { FeatureButtons } from '@/lib/chat/attachments';
import type { ChatFile } from '@/lib/chat/history';
import { useAuthStore } from '@/lib/stores/authStore';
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

/** Ports MessageInput/InputMenu.svelte: take a photo (touch devices), upload files, attach a web page, knowledge, notes or chats. */
export function AttachMenu({
	onFiles,
	onWeb,
	onItem,
	canUpload,
	canWeb,
	notesEnabled,
	onPrompt
}: {
	onFiles: (files: File[], opts?: AttachOptions) => void;
	onWeb: (urls: string[]) => void;
	onItem: (item: ChatFile) => void;
	canUpload: boolean;
	canWeb: boolean;
	notesEnabled: boolean;
	/** Insert prompt: a saved prompt picked here goes into the message. Left out, the item is not shown. */
	onPrompt?: (prompt: Prompt) => void;
}) {
	const input = useRef<HTMLInputElement>(null);
	const camera = useRef<HTMLInputElement>(null);
	const touch = useMediaQuery('(pointer: coarse)');
	const [web, setWeb] = useState(false);
	const [prompting, setPrompting] = useState(false);
	const [picker, setPicker] = useState<PickKind | null>(null);
	return (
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
			<DropdownMenu>
				<Tip content="Attach">
					<DropdownMenuTrigger asChild>
						<Button type="button" aria-label="Attach" variant="ghost" size="icon-sm">
							<Plus aria-hidden className="size-4" />
						</Button>
					</DropdownMenuTrigger>
				</Tip>
				<DropdownMenuContent align="start" side="top" className="w-56">
					{touch && (
						<DropdownMenuItem disabled={!canUpload} onSelect={() => camera.current?.click()}>
							<Camera /> Take photo
						</DropdownMenuItem>
					)}
					<DropdownMenuItem disabled={!canUpload} onSelect={() => input.current?.click()}>
						<Upload /> Upload files
					</DropdownMenuItem>
					<DropdownMenuItem disabled={!canWeb} onSelect={() => setWeb(true)}>
						<Link /> Attach a web page
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={() => setPicker('knowledge')}>
						<BookOpen /> Attach knowledge
					</DropdownMenuItem>
					{notesEnabled && (
						<DropdownMenuItem onSelect={() => setPicker('notes')}>
							<NotebookText /> Attach notes
						</DropdownMenuItem>
					)}
					<DropdownMenuItem onSelect={() => setPicker('chats')}>
						<MessageSquare /> Reference chats
					</DropdownMenuItem>
					{onPrompt && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem onSelect={() => setPrompting(true)}>
								<SquareSlash /> Insert prompt
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<AttachWebpageDialog open={web} onOpenChange={setWeb} onSubmit={onWeb} />
			{onPrompt && <PromptPicker open={prompting} onClose={() => setPrompting(false)} onPick={onPrompt} />}
			<AttachPicker kind={picker} onClose={() => setPicker(null)} onPick={onItem} />
		</>
	);
}

export type Toggles = { webSearch: boolean; imageGeneration: boolean; codeInterpreter: boolean };
type Tool = { id: string; name: string; meta?: { description?: string } };

/**
 * Ports MessageInput/IntegrationsMenu.svelte as the Tools menu: the tools to
 * offer the model and the Web search, Image and Code interpreter switches
 * (each shown only when the server, the user's permissions and every
 * selected model allow it). Its button counts what is on (#1083), and
 * switched-on features also show as chips beside it, to switch off.
 */
export function IntegrationsMenu({
	tools,
	toolIds,
	onToolIds,
	buttons,
	toggles,
	onToggles
}: {
	tools: Tool[];
	toolIds: string[];
	onToolIds: (ids: string[]) => void;
	buttons: FeatureButtons;
	toggles: Toggles;
	onToggles: (t: Toggles) => void;
}) {
	const [toolQuery, setToolQuery] = useState('');
	const anyFeature = buttons.webSearch || buttons.imageGeneration || buttons.codeInterpreter;
	if (!tools.length && !anyFeature) return null;
	const shown = tools.filter((t) => t.name.toLowerCase().includes(toolQuery.toLowerCase()));
	const feature = (key: keyof Toggles, label: string, icon: ReactNode) => (
		<label className="hover:bg-muted flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm">
			{icon}
			<span className="flex-1">{label}</span>
			<Switch aria-label={label} checked={toggles[key]} onCheckedChange={(v) => onToggles({ ...toggles, [key]: v })} />
		</label>
	);
	const active: [keyof Toggles, string, ReactNode][] = [
		['webSearch', 'Web search', <Globe key="w" className="size-3.5" />],
		['imageGeneration', 'Image', <ImageIcon key="i" className="size-3.5" />],
		['codeInterpreter', 'Code interpreter', <Code2 key="c" className="size-3.5" />]
	];
	const on = toolIds.length + active.filter(([k]) => toggles[k] && buttons[k]).length;
	return (
		<>
			<DropdownMenu>
				<Tip content="Tools">
					<DropdownMenuTrigger asChild>
						<Button
							type="button"
							aria-label={on > 0 ? `Tools (${on} on)` : 'Tools'}
							variant="ghost"
							size={on > 0 ? 'sm' : 'icon-sm'}
						>
							<Settings2 aria-hidden className="size-4" />
							{on > 0 && (
								<Badge variant="secondary" data-numeric>
									{on}
								</Badge>
							)}
						</Button>
					</DropdownMenuTrigger>
				</Tip>
				<DropdownMenuContent align="start" side="top" className="w-64" onKeyDown={(e) => e.stopPropagation()}>
					{buttons.webSearch && feature('webSearch', 'Web search', <Globe className="size-4" />)}
					{buttons.imageGeneration && feature('imageGeneration', 'Image', <ImageIcon className="size-4" />)}
					{buttons.codeInterpreter && feature('codeInterpreter', 'Code interpreter', <Code2 className="size-4" />)}
					{tools.length > 0 && (
						<>
							{anyFeature && <DropdownMenuSeparator />}
							<DropdownMenuLabel className="flex items-center gap-1">
								<Wrench className="size-3.5" /> Tools
							</DropdownMenuLabel>
							{tools.length > 6 && (
								<Input
									value={toolQuery}
									onChange={(e) => setToolQuery(e.target.value)}
									placeholder="Search tools"
									aria-label="Search tools"
									className="mx-1 mb-1 h-7 w-[calc(100%-0.5rem)]"
								/>
							)}
							<div className="max-h-56 overflow-y-auto">
								{shown.map((t) => (
									<label
										key={t.id}
										className="hover:bg-muted flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm"
									>
										<span className="min-w-0 flex-1 truncate" title={t.meta?.description}>
											{t.name}
										</span>
										<Switch
											aria-label={t.name}
											checked={toolIds.includes(t.id)}
											onCheckedChange={(v) => onToolIds(v ? [...toolIds, t.id] : toolIds.filter((x) => x !== t.id))}
										/>
									</label>
								))}
								{!shown.length && <p className="text-muted-foreground px-2 py-2 text-xs">No tools found</p>}
							</div>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			{active
				.filter(([k]) => toggles[k] && buttons[k])
				.map(([k, label, icon]) => (
					<Button
						key={k}
						type="button"
						aria-label={`${label} (on)`}
						variant="ghost"
						size="sm"
						className="bg-brand/10 text-brand"
						onClick={() => onToggles({ ...toggles, [k]: false })}
					>
						{icon}
						{label}
					</Button>
				))}
		</>
	);
}
