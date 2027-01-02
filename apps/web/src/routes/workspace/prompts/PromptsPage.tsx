import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import saveAs from 'file-saver';
import { Check, Clipboard, Copy, Download, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { TagSelector, ViewSelector } from '@/components/common/FilterSelects';
import { toastFailure } from '@/components/common/failureToast';
import { ListEmptyState, ListMatchCount, ListSearchBar, SortHeaderButton } from '@/components/common/ListChrome';
import { LoadFailed } from '@/components/common/LoadFailed';
import { PagePagination } from '@/components/common/PagePagination';
import { Spinner } from '@/components/common/Spinner';
import { Tip } from '@/components/common/Tip';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { RowButton } from '@/components/ui/row-button';
import { Switch } from '@/components/ui/switch';
import { createNewPrompt, deletePromptById, getPromptItems, getPromptTags, togglePromptById } from '@/lib/apis/prompts';
import { useAuthStore } from '@/lib/stores/authStore';
import { useDocumentTitle } from '@/lib/stores/configStore';
import { useWorkspaceStore } from '@/lib/stores/workspaceStore';
import { capitalizeFirstLetter, copyToClipboard, slugify } from '@/lib/utils';
import { dayjs } from '@/lib/utils/dates';
import { useDebouncedValue } from '@/lib/utils/useDebouncedValue';
import { routePaths } from '@/routes/routePaths';
import { useSingleUser } from '@/routes/workspace/workspaceAccess';
import { PromptCreateDialog } from './PromptCreateDialog';
import {
	type PromptDraft,
	type PromptListItem,
	parsePromptImport,
	sanitizeExternalDraft,
	toPromptDraft
} from './promptTypes';

const PER_PAGE = 30;

/** A command as typed in chat: one leading slash, whether or not the stored command carries one. */
const slashCommand = (command?: string) => `/${(command ?? '').replace(/^\//, '')}`;

/**
 * Ports workspace/Prompts.svelte: the searchable, filterable, sortable,
 * paginated list of prompts, with per-row copy / enable-toggle / menu, and the
 * create dialog. `showCreateOnMount` is what `/workspace/prompts/create` sets
 * (the Svelte route is this same component with the modal pre-opened, closing
 * back to the list).
 *
 * Differences from the Svelte version worth knowing:
 * - Fetching is a TanStack query keyed on the filters, not a reactive block
 *   that re-runs on any of six variables changing (and needs `loading` set by
 *   hand). Search is debounced by debouncing the query value itself.
 * - "Export JSON" writes the rows currently *loaded* -- one page of 30, not
 *   every prompt. Same as the original, kept as-is rather than silently
 *   widened; a row's own Export exports just that prompt.
 */
export function PromptsPage({ showCreateOnMount = false }: { showCreateOnMount?: boolean }) {
	const token = useAuthStore((s) => s.token) ?? '';
	const user = useAuthStore((s) => s.user);
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const setActions = useWorkspaceStore((s) => s.setActions);
	const setCount = useWorkspaceStore((s) => s.setCount);

	const [query, setQuery] = useState('');
	const debouncedQuery = useDebouncedValue(query, 300);
	const [storedView, setViewOption] = useState(() => localStorage.workspaceViewOption || '');
	// WRD-4, S4-D1: with one account there is nothing to filter by owner, and a stored view is ignored.
	const singleUser = useSingleUser();
	const viewOption = singleUser ? '' : storedView;
	const [selectedTag, setSelectedTag] = useState('');
	const [sortKey, setSortKey] = useState('updated_at');
	const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
	const [page, setPage] = useState(1);

	const [showCreate, setShowCreate] = useState(showCreateOnMount);
	const [createDraft, setCreateDraft] = useState<PromptDraft | null>(null);
	const [deleting, setDeleting] = useState<PromptListItem | null>(null);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	// Enable/disable is optimistic: the switch flips at once and rolls back if the call fails.
	const [activeOverride, setActiveOverride] = useState<Record<string, boolean>>({});
	const importInput = useRef<HTMLInputElement>(null);

	const isAdmin = user?.role === 'admin';
	const canImport = isAdmin || Boolean(user?.permissions?.workspace?.prompts_import);
	const canExport = isAdmin || Boolean(user?.permissions?.workspace?.prompts_export);

	const list = useQuery({
		queryKey: ['prompts', debouncedQuery, viewOption, selectedTag, sortKey, sortDirection, page],
		queryFn: async () => {
			const res = await getPromptItems(token, debouncedQuery, viewOption, selectedTag, sortKey, sortDirection, page);
			return res as { items: PromptListItem[]; total: number };
		},
		placeholderData: keepPreviousData
	});
	const tagsQuery = useQuery({
		queryKey: ['prompt-tags'],
		queryFn: () => getPromptTags(token).catch(() => [] as string[])
	});
	const prompts = list.data?.items ?? null;
	const total = list.data?.total ?? 0;
	const tags = tagsQuery.data ?? [];

	const failed = list.isError;
	// DAT-2, #955: the tab counts the whole list; a search or filter only narrows what is shown here.
	const filtered = debouncedQuery !== '' || viewOption !== '' || selectedTag !== '';
	const wholeCount = useWorkspaceStore((s) => s.counts.prompts);
	useEffect(() => {
		if (list.data && !list.isPlaceholderData && !filtered) setCount('prompts', list.data.total);
	}, [list.data, list.isPlaceholderData, filtered, setCount]);
	const refetchList = () => queryClient.invalidateQueries({ queryKey: ['prompts'] });

	// --- the layout's Create button --------------------------------------
	useEffect(() => {
		setActions([
			{
				id: 'prompts-new',
				label: 'New prompt',
				onClick: () => {
					setCreateDraft(null);
					setShowCreate(true);
				}
			},
			{
				id: 'prompts-import',
				label: 'Import JSON',
				onClick: () => importInput.current?.click(),
				visible: canImport
			},
			{
				id: 'prompts-export',
				label: 'Export JSON',
				onClick: () => {
					const blob = new Blob([JSON.stringify(prompts)], { type: 'application/json' });
					saveAs(blob, `prompts-export-${Date.now()}.json`);
				},
				visible: canExport
			}
		]);
		return () => setActions([]);
	}, [setActions, canImport, canExport, prompts]);

	// --- a prompt stashed by a clone or link import ----------------------
	useEffect(() => {
		const stashed = sessionStorage.prompt;
		if (stashed) {
			sessionStorage.removeItem('prompt');
			try {
				const draft = sanitizeExternalDraft(JSON.parse(stashed));
				if (draft) {
					setCreateDraft(draft);
					setShowCreate(true);
				}
			} catch (error) {
				console.error('Ignoring malformed stashed prompt', error);
			}
		}
	}, []);

	// --- mutations -------------------------------------------------------
	const closeCreate = () => {
		setShowCreate(false);
		setCreateDraft(null);
		if (showCreateOnMount) navigate(routePaths.workspacePrompts);
	};

	// A failure is thrown to the dialog, which says it at the field it concerns (FRM-2: COMMAND_TAKEN under Command).
	// The dialog closes itself once this resolves, so its unsaved-draft guard lets that close through.
	const createPrompt = async (draft: PromptDraft) => {
		const res = await createNewPrompt(token, draft);
		if (!res) throw new Error('The server sent no prompt back.');
		toast.success('Prompt created');
		setPage(1);
		await refetchList();
	};

	const deleteMutation = useMutation({
		mutationFn: (prompt: PromptListItem) => deletePromptById(token, prompt.id),
		onSuccess: (res, prompt) => {
			if (res) toast.success(`Deleted “${prompt.name}”`);
		},
		onError: (error, prompt) => toastFailure(`Couldn't delete “${prompt.name}”.`, error),
		onSettled: () => {
			setPage(1);
			refetchList();
		}
	});

	const toggleActive = async (prompt: PromptListItem, next: boolean) => {
		setActiveOverride((prev) => ({ ...prev, [prompt.id]: next }));
		try {
			await togglePromptById(token, prompt.id);
		} catch (error) {
			toast.error(`${error}`);
			setActiveOverride((prev) => ({ ...prev, [prompt.id]: !next }));
		}
	};

	const cloneHandler = (prompt: PromptListItem) => {
		const base = prompt.command.startsWith('/') ? prompt.command.substring(1) : prompt.command;
		setCreateDraft(
			toPromptDraft({
				...prompt,
				name: `${prompt.name} (Clone)`,
				command: slugify(`${base} clone`)
			})
		);
		setShowCreate(true);
	};

	const copyHandler = async (prompt: PromptListItem) => {
		if (await copyToClipboard(prompt.content ?? '')) {
			setCopiedId(prompt.command);
			setTimeout(() => setCopiedId(null), 2000);
		}
	};

	const importFile = (file: File) => {
		const reader = new FileReader();
		reader.onload = async (event) => {
			try {
				const saved = parsePromptImport(String(event.target?.result));
				if (saved.length === 0) toast.error('No valid prompts found in that file.');
				for (const prompt of saved) {
					await createNewPrompt(token, prompt).catch((error) => {
						toastFailure(`Couldn't import “${prompt.name}”.`, error);
						return null;
					});
				}
				setPage(1);
				await refetchList();
			} catch (error) {
				toast.error(`${error}`);
			} finally {
				if (importInput.current) importInput.current.value = '';
			}
		};
		reader.readAsText(file);
	};

	const sortBy = (key: string) => {
		if (sortKey === key) {
			setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
		} else {
			setSortKey(key);
			setSortDirection(key === 'updated_at' ? 'desc' : 'asc');
		}
		setPage(1);
	};
	const openPrompt = (prompt: PromptListItem) => navigate(`${routePaths.workspacePrompts}/${prompt.id}`);
	useDocumentTitle('Prompts');

	return (
		<div className="space-y-1">
			<ConfirmDialog
				open={deleting !== null}
				onOpenChange={(open) => !open && setDeleting(null)}
				title={`Delete “${deleting?.name ?? ''}”?`}
				confirmLabel="Delete prompt"
				destructive
				onConfirm={() => {
					if (deleting) deleteMutation.mutate(deleting);
					setDeleting(null);
				}}
			>
				<code>{slashCommand(deleting?.command)}</code> stops working. It can't be undone.
			</ConfirmDialog>

			<PromptCreateDialog open={showCreate} draft={createDraft} onSubmit={createPrompt} onClose={closeCreate} />

			<input
				ref={importInput}
				id="prompts-import-input"
				type="file"
				accept=".json"
				hidden
				onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])}
			/>

			<ListSearchBar
				value={query}
				placeholder="Search Prompts"
				onChange={(value) => {
					setQuery(value);
					setPage(1);
				}}
			>
				{!singleUser && (
					<ViewSelector
						value={viewOption}
						onChange={(value) => {
							localStorage.workspaceViewOption = value;
							setViewOption(value);
							setPage(1);
						}}
					/>
				)}
				{tags.length > 0 && (
					<TagSelector
						value={selectedTag}
						tags={tags}
						onChange={(value) => {
							setSelectedTag(value);
							setPage(1);
						}}
					/>
				)}
			</ListSearchBar>

			{failed ? (
				<LoadFailed what="prompts" error={list.error} onRetry={() => list.refetch()} retrying={list.isFetching} />
			) : prompts === null ? (
				<div className="my-16 mb-24 flex h-full w-full items-center justify-center">
					<Spinner />
				</div>
			) : prompts.length !== 0 ? (
				<div className="my-1">
					{(filtered || list.isPlaceholderData) && (
						<ListMatchCount shown={total} total={wholeCount} noun="prompts" updating={list.isPlaceholderData} />
					)}
					<div className="text-muted-foreground flex w-full items-center gap-2 px-1.5 pb-0.5 text-xs">
						<SortHeaderButton
							label="Title"
							active={sortKey === 'name'}
							direction={sortDirection}
							className="flex min-w-0 flex-1 items-center gap-1 py-0.5 text-left"
							onClick={() => sortBy('name')}
						/>
						{!singleUser && <div className="hidden w-44 shrink-0 md:block" />}
						<SortHeaderButton
							label="Updated at"
							active={sortKey === 'updated_at'}
							direction={sortDirection}
							className="flex w-36 shrink-0 items-center justify-end gap-1 py-0.5 text-right"
							onClick={() => sortBy('updated_at')}
						/>
					</div>

					{/* The rows are busy, not the line above them: a busy region may hold back its live status (DAT-2). */}
					<div className="grid gap-y-0.5" aria-busy={list.isPlaceholderData || undefined}>
						{prompts.map((prompt) => {
							const updatedAt = (prompt.updated_at ?? prompt.created_at) * 1000;
							const isActive = activeOverride[prompt.id] ?? prompt.is_active !== false;
							return (
								// The row's controls sit beside the button that opens it, not inside it (ACT-7).
								<div
									key={prompt.id}
									className="group hover:bg-muted/50 flex min-h-8 w-full min-w-0 items-center gap-2 rounded-xl px-2 py-1"
								>
									<RowButton
										className="flex min-w-0 flex-1 items-center gap-2 self-stretch hover:bg-transparent"
										onClick={() => openPrompt(prompt)}
									>
										<div className="flex min-w-0 flex-1 flex-col overflow-hidden">
											<div className="flex min-w-0 items-center gap-2 overflow-hidden">
												<Tip content={prompt.name} side="top">
													<div className="min-w-0 truncate text-dense leading-5 group-hover:underline">
														{prompt.name}
													</div>
												</Tip>
												<Tip content={dayjs(updatedAt).format('LLLL')}>
													<div
														aria-hidden
														className="text-foreground-muted hidden shrink-0 text-caption leading-5 sm:block"
													>
														{dayjs(updatedAt).fromNow()}
													</div>
												</Tip>
												{!prompt.write_access && <Badge variant="secondary">Read only</Badge>}
											</div>
											{/* LAY-4: line 2 says what it is; below sm it also carries the time. */}
											<div className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden text-caption leading-4">
												<span className="text-muted-foreground min-w-0 truncate font-mono sm:max-w-[50%] sm:shrink-0">
													{slashCommand(prompt.command)}
												</span>
												{prompt.content && (
													<Tip content={prompt.content} side="top">
														<span className="text-foreground-muted hidden min-w-0 truncate sm:block">
															{prompt.content}
														</span>
													</Tip>
												)}
												<span aria-hidden className="text-foreground-muted ms-auto shrink-0 sm:hidden">
													{dayjs(updatedAt).fromNow()}
												</span>
											</div>
										</div>

										{/* WRD-4: an owner says nothing with one account; it is not part of the row's name (A11Y-2). */}
										{!singleUser && (
											<div
												aria-hidden
												className="text-muted-foreground hidden max-w-44 shrink-0 self-center truncate text-right text-caption leading-5 md:block"
											>
												<Tip content={prompt.user?.email ?? 'Deleted User'} side="top">
													<div className="truncate">
														{capitalizeFirstLetter(prompt.user?.name ?? prompt.user?.email ?? 'Deleted User')}
													</div>
												</Tip>
											</div>
										)}
									</RowButton>

									<div className="ml-2 flex shrink-0 flex-row items-center self-center">
										<>
											{/* LAY-4: below sm the row keeps the menu and switch; Copy moves into the menu. */}
											<Tip content="Copy Prompt">
												<Button
													variant="ghost"
													size="icon-sm"
													type="button"
													className="hidden sm:inline-flex"
													aria-label="Copy Prompt"
													onClick={(e) => {
														e.stopPropagation();
														copyHandler(prompt);
													}}
												>
													{copiedId === prompt.command ? (
														<Check className="size-4" strokeWidth={1.5} />
													) : (
														<Clipboard className="size-4" strokeWidth={1.5} />
													)}
												</Button>
											</Tip>

											<div className="ml-0.5 flex shrink-0 flex-row items-center gap-1.5 self-center">
												<DropdownMenu>
													<Tip content="More">
														<DropdownMenuTrigger asChild>
															<Button
																variant="ghost"
																size="icon-sm"
																type="button"
																aria-label="Prompt Menu"
																onClick={(e) => e.stopPropagation()}
															>
																<MoreHorizontal className="size-4" />
															</Button>
														</DropdownMenuTrigger>
													</Tip>
													<DropdownMenuContent align="end" className="min-w-40">
														<DropdownMenuItem className="sm:hidden" onSelect={() => copyHandler(prompt)}>
															<Clipboard />
															Copy prompt
														</DropdownMenuItem>
														<DropdownMenuItem onSelect={() => openPrompt(prompt)}>
															<Pencil />
															Edit
														</DropdownMenuItem>
														<DropdownMenuItem onSelect={() => cloneHandler(prompt)}>
															<Copy />
															Clone
														</DropdownMenuItem>
														{canExport && (
															<DropdownMenuItem
																onSelect={() =>
																	saveAs(
																		new Blob([JSON.stringify([prompt])], { type: 'application/json' }),
																		`prompt-export-${Date.now()}.json`
																	)
																}
															>
																<Download />
																Export
															</DropdownMenuItem>
														)}
														<DropdownMenuSeparator />
														<DropdownMenuItem variant="destructive" onSelect={() => setDeleting(prompt)}>
															<Trash2 />
															Delete
														</DropdownMenuItem>
													</DropdownMenuContent>
												</DropdownMenu>

												<span className="flex h-6 items-center">
													<Switch
														aria-label={`Enable ${prompt.name}`}
														checked={isActive}
														onCheckedChange={(next) => toggleActive(prompt, next)}
													/>
												</span>
											</div>
										</>
									</div>
								</div>
							);
						})}
					</div>
				</div>
			) : (
				<ListEmptyState
					title="No prompts yet"
					description="A prompt is text you reuse: insert it from the + menu in a chat."
					action={
						<Button size="sm" type="button" onClick={() => setShowCreate(true)}>
							New prompt
						</Button>
					}
					query={debouncedQuery}
					filtered={viewOption !== '' || selectedTag !== ''}
					onClear={() => {
						setQuery('');
						localStorage.workspaceViewOption = '';
						setViewOption('');
						setSelectedTag('');
						setPage(1);
					}}
				/>
			)}

			{total > PER_PAGE && (
				<div className="mt-4 mb-2 flex justify-center">
					<PagePagination page={page} count={total} perPage={PER_PAGE} onPageChange={setPage} />
				</div>
			)}
		</div>
	);
}
