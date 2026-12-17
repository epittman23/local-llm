import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import saveAs from 'file-saver';
import {
	CheckCircle,
	ChevronDown,
	Copy,
	Download,
	Eye,
	EyeOff,
	Link2,
	Minus,
	MoreHorizontal,
	Pencil,
	Pin,
	PinOff,
	SquarePen,
	Trash2
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { TagSelector, ViewSelector } from '@/components/common/FilterSelects';
import { toastFailure } from '@/components/common/failureToast';
import { ListEmptyState, ListMatchCount, ListSearchBar, SortHeaderButton } from '@/components/common/ListChrome';
import { LoadFailed } from '@/components/common/LoadFailed';
import { PagePagination } from '@/components/common/PagePagination';
import { Spinner } from '@/components/common/Spinner';
import { Tip } from '@/components/common/Tip';
import { ProfileAvatar } from '@/components/ui/avatar';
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
import { deleteModelById, getModelById, getModelItems, getModelTags, toggleModelById } from '@/lib/apis/models';
import { WEBUI_API_BASE_URL } from '@/lib/constants';
import { useUserSettings } from '@/lib/settings/userSettings';
import { useAuthStore } from '@/lib/stores/authStore';
import { useDocumentTitle } from '@/lib/stores/configStore';
import { useWorkspaceStore } from '@/lib/stores/workspaceStore';
import { capitalizeFirstLetter, copyToClipboard } from '@/lib/utils';
import { dayjs } from '@/lib/utils/dates';
import { useDebouncedValue } from '@/lib/utils/useDebouncedValue';
import { routePaths } from '@/routes/routePaths';
import { useSingleUser } from '@/routes/workspace/workspaceAccess';
import { type BulkAction, runBulkAction, setVisibility } from './modelBulk';
import { parseModelImport, saveImportedModel } from './modelImport';

const PER_PAGE = 30;

/** An endpoint that fails or answers with something unexpected counts as an empty list. */
const asArray = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

type ModelRow = {
	id: string;
	name: string;
	base_model_id?: string | null;
	is_active?: boolean;
	write_access?: boolean;
	updated_at: number;
	meta?: Record<string, any> | null;
	user?: { name?: string; email?: string } | null;
} & Record<string, any>;

/**
 * Ports workspace/Models.svelte: the searchable, filterable, sortable, paginated
 * list of model presets, with per-row menu, enable switch, and bulk Enable / Disable /
 * Show / Hide All. Differences from the Svelte version worth knowing:
 *
 * - Pinning ("Keep in sidebar") reads and writes the user's saved UI settings
 *   through `useUserSettings`, optimistically, instead of a global store.
 * - The global `models` store the Svelte page refreshes after every change is
 *   the ['models-all'] query here, invalidated the same way.
 * - Importing a file never takes access grants from it, and "Share" sends only
 *   the model's own definition (see modelImport.ts).
 * - The bulk actions skip models the user can't write, and say how many they
 *   skipped; Show / Hide All send each model's own fields, not the list row
 *   (see modelBulk.ts).
 */
export function ModelsPage() {
	const token = useAuthStore((s) => s.token) ?? '';
	const user = useAuthStore((s) => s.user);
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const setActions = useWorkspaceStore((s) => s.setActions);
	const setCount = useWorkspaceStore((s) => s.setCount);
	const { pinnedModels, togglePinned } = useUserSettings();

	const [query, setQuery] = useState('');
	const debouncedQuery = useDebouncedValue(query, 300);
	const [storedView, setViewOption] = useState(() => localStorage.workspaceViewOption ?? '');
	// WRD-4, S4-D1: with one account there is nothing to filter by owner, and a stored view is ignored.
	const singleUser = useSingleUser();
	const viewOption = singleUser ? '' : storedView;
	const [selectedTag, setSelectedTag] = useState('');
	const [sortKey, setSortKey] = useState('updated_at');
	const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
	const [page, setPage] = useState(1);
	const [deleting, setDeleting] = useState<ModelRow | null>(null);
	const [activeOverride, setActiveOverride] = useState<Record<string, boolean>>({});
	const importInput = useRef<HTMLInputElement>(null);

	const isAdmin = user?.role === 'admin';
	const can = (key: string) => isAdmin || Boolean(user?.permissions?.workspace?.[key]);
	const canImport = can('models_import');
	const canExport = can('models_export');

	const list = useQuery({
		queryKey: ['workspace-models', debouncedQuery, viewOption, selectedTag, sortKey, sortDirection, page],
		queryFn: async () =>
			(await getModelItems(token, debouncedQuery, viewOption, selectedTag, sortKey, sortDirection, page)) as {
				items: ModelRow[];
				total: number;
			},
		placeholderData: keepPreviousData
	});
	const tags = useQuery({
		queryKey: ['workspace-model-tags'],
		queryFn: async () => asArray<string>(await getModelTags(token).catch(() => []))
	});
	const models = list.data?.items ?? null;
	const total = list.data?.total ?? 0;

	const failed = list.isError;
	// DAT-2, #955: the tab counts the whole list; a search or filter only narrows what is shown here.
	const filtered = debouncedQuery !== '' || viewOption !== '' || selectedTag !== '';
	const wholeCount = useWorkspaceStore((s) => s.counts.models);
	useEffect(() => {
		if (list.data && !list.isPlaceholderData && !filtered) setCount('models', list.data.total);
	}, [list.data, list.isPlaceholderData, filtered, setCount]);
	useDocumentTitle('Models');

	const refetch = async () => {
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: ['workspace-models'] }),
			queryClient.invalidateQueries({ queryKey: ['models-all'] })
		]);
	};

	const fullModel = async (m: ModelRow) => (await getModelById(token, m.id).catch(() => null)) ?? m;

	// --- the layout's Create button ------------------------------------------
	useEffect(() => {
		setActions([
			{ id: 'models-new', label: 'New model', href: routePaths.workspaceModelsCreate },
			{ id: 'models-import', label: 'Import JSON', onClick: () => importInput.current?.click(), visible: canImport },
			{
				id: 'models-export',
				label: 'Export JSON',
				onClick: async () => {
					const full = await Promise.all((models ?? []).map(fullModel));
					saveAs(new Blob([JSON.stringify(full)], { type: 'application/json' }), `models-export-${Date.now()}.json`);
				},
				visible: canExport
			}
		]);
		return () => setActions([]);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [setActions, canImport, canExport, models, token]);

	// --- row actions ----------------------------------------------------------
	const openModel = (m: ModelRow) =>
		m.write_access && navigate(`${routePaths.workspaceModelsEdit}?id=${encodeURIComponent(m.id)}`);

	const deleteModel = async (m: ModelRow) => {
		const res = await deleteModelById(token, m.id).catch((error) => {
			toastFailure(`Couldn't delete “${m.name}”.`, error);
			return null;
		});
		if (res) {
			toast.success(`Deleted “${m.name}”`);
			setPage(1);
		}
		await refetch();
	};

	const setHidden = async (m: ModelRow, hidden: boolean) => {
		if (await setVisibility(token, m, hidden)) setPage(1);
		await refetch();
	};

	const toggleActive = async (m: ModelRow, next: boolean) => {
		setActiveOverride((prev) => ({ ...prev, [m.id]: next }));
		try {
			await toggleModelById(token, m.id);
			queryClient.invalidateQueries({ queryKey: ['models-all'] });
		} catch (e) {
			toast.error(`${e}`);
			setActiveOverride((prev) => ({ ...prev, [m.id]: !next }));
		}
	};

	const cloneModel = async (m: ModelRow) => {
		const full = await fullModel(m);
		sessionStorage.model = JSON.stringify({ ...full, id: `${full.id}-clone`, name: `${full.name} (Clone)` });
		navigate(routePaths.workspaceModelsCreate);
	};

	const exportModel = async (m: ModelRow) => {
		const full = await fullModel(m);
		saveAs(new Blob([JSON.stringify([full])], { type: 'application/json' }), `${full.id}-${Date.now()}.json`);
	};

	const copyLink = async (m: ModelRow) => {
		const ok = await copyToClipboard(`${window.location.origin}/?model=${encodeURIComponent(m.id)}`);
		if (ok) toast.success('Copied link to clipboard');
		else toast.error('Failed to copy link');
	};

	// --- bulk actions over *every* page of the current search ----------------
	const fetchAll = async (): Promise<ModelRow[]> => {
		const all: ModelRow[] = [];
		for (let p = 1; ; p++) {
			const res = (await getModelItems(token, debouncedQuery, viewOption, selectedTag, null, null, p)) as {
				items: ModelRow[];
				total: number;
			} | null;
			if (!res?.items?.length) break;
			all.push(...res.items);
			if (all.length >= res.total) break;
		}
		return all;
	};
	const bulk = async (action: BulkAction) => {
		await runBulkAction(token, fetchAll, action);
		setActiveOverride({});
		await refetch();
	};
	const enableAll = () => bulk('enable');
	const disableAll = () => bulk('disable');
	const showAll = () => bulk('show');
	const hideAll = () => bulk('hide');

	// --- import ---------------------------------------------------------------
	const importFile = (file: File) => {
		const reader = new FileReader();
		reader.onload = async (event) => {
			let incoming;
			try {
				incoming = parseModelImport(String(event.target?.result));
			} catch {
				toast.error("That file isn't a models export (it isn't valid JSON).");
				return;
			}
			for (const model of incoming) {
				// Update a model that already exists, create it otherwise.
				await saveImportedModel(token, model).catch((error) => {
					toastFailure(`Couldn't import “${model.name ?? model.id}”.`, error);
					return null;
				});
			}
			setPage(1);
			await refetch();
		};
		reader.readAsText(file);
		if (importInput.current) importInput.current.value = '';
	};

	const clearFilters = () => {
		setQuery('');
		localStorage.workspaceViewOption = '';
		setViewOption('');
		setSelectedTag('');
		setPage(1);
	};

	const sortBy = (key: string) => {
		if (sortKey === key) setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
		else {
			setSortKey(key);
			setSortDirection(key === 'updated_at' ? 'desc' : 'asc');
		}
		setPage(1);
	};

	return (
		<div className="space-y-1">
			<ConfirmDialog
				open={deleting !== null}
				onOpenChange={(open) => !open && setDeleting(null)}
				title={`Delete “${deleting?.name ?? ''}”?`}
				confirmLabel="Delete model"
				destructive
				onConfirm={() => {
					if (deleting) deleteModel(deleting);
					setDeleting(null);
				}}
			>
				It can't be undone. Chats that used it keep their messages.
			</ConfirmDialog>

			<input
				ref={importInput}
				id="models-import-input"
				type="file"
				accept=".json"
				hidden
				onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])}
			/>

			<ListSearchBar
				value={query}
				placeholder="Search Models"
				onChange={(value) => {
					setQuery(value.slice(0, 500));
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
				{(tags.data ?? []).length > 0 && (
					<TagSelector
						value={selectedTag}
						tags={tags.data ?? []}
						onChange={(value) => {
							setSelectedTag(value);
							setPage(1);
						}}
					/>
				)}
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="sm" aria-label="Actions">
							<span className="min-w-0 truncate">Actions</span>
							<ChevronDown />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-44">
						<DropdownMenuItem onSelect={enableAll}>
							<CheckCircle />
							Enable All
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={disableAll}>
							<Minus />
							Disable All
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={showAll}>
							<Eye />
							Show All
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={hideAll}>
							<EyeOff />
							Hide All
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</ListSearchBar>

			{failed ? (
				<LoadFailed what="models" error={list.error} onRetry={() => list.refetch()} retrying={list.isFetching} />
			) : models === null ? (
				<div className="flex h-full w-full items-center justify-center py-10">
					<Spinner className="size-4" />
				</div>
			) : models.length === 0 ? (
				<ListEmptyState
					title="No models yet"
					description="A model is a base model with your own name, system prompt, knowledge and tools."
					action={
						<Button size="sm" asChild>
							<Link to={routePaths.workspaceModelsCreate}>New model</Link>
						</Button>
					}
					query={debouncedQuery}
					filtered={viewOption !== '' || selectedTag !== ''}
					onClear={clearFilters}
				/>
			) : (
				<div id="model-list" className="my-1">
					{(filtered || list.isPlaceholderData) && (
						<ListMatchCount shown={total} total={wholeCount} noun="models" updating={list.isPlaceholderData} />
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
						{models.map((model) => {
							const isActive = activeOverride[model.id] ?? Boolean(model.is_active);
							const hidden = Boolean(model.meta?.hidden);
							const tags: string[] = (model.meta?.tags ?? [])
								.map((t: { name?: string } | string) => (typeof t === 'string' ? t : t?.name))
								.filter(Boolean);
							const description = (model.meta?.description ?? '').trim();
							const pinned = pinnedModels.includes(model.id);
							const updated = dayjs(model.updated_at * 1000);
							const rowContent = (
								<>
									<div className="mr-1 shrink-0 self-center">
										<ProfileAvatar
											src={`${WEBUI_API_BASE_URL}/models/model/profile/image?id=${encodeURIComponent(model.id)}`}
											name={model.name ?? model.id}
										/>
									</div>
									{/* LAY-4: line 1 is the name and its state; line 2 what it is. Below sm the time moves to line 2. */}
									<div className="flex min-w-0 flex-1 flex-col">
										<div className="flex min-w-0 items-center gap-2">
											<Tip content={model.name} side="top">
												<div
													className={`min-w-0 truncate text-dense leading-5 ${model.write_access ? 'group-hover:underline' : ''}`}
												>
													{model.name}
												</div>
											</Tip>
											<div
												aria-hidden
												className="text-muted-foreground hidden max-w-[40%] min-w-0 shrink-0 truncate text-caption leading-5 sm:block"
											>
												{model.id}
											</div>
											<Tip content={updated.format('LLLL')}>
												<div
													aria-hidden
													className="text-foreground-muted hidden shrink-0 text-caption leading-5 sm:block"
												>
													{updated.fromNow()}
												</div>
											</Tip>
											{/* DAT-3, COL-2: a row's state is a neutral badge, never a dimmed row. */}
											{hidden && <Badge variant="secondary">Hidden</Badge>}
											{!isActive && <Badge variant="secondary">Off</Badge>}
											{!model.write_access && <Badge variant="secondary">Read only</Badge>}
										</div>
										<div className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden text-caption leading-4">
											{model.base_model_id ? (
												<span className="text-foreground-muted min-w-0 truncate font-mono">{model.base_model_id}</span>
											) : (
												description && <span className="text-foreground-muted min-w-0 truncate">{description}</span>
											)}
											{/* Below sm the base model and the time fill line 2; the tags stay one filter away. */}
											{tags.slice(0, 3).map((tag) => (
												<Badge
													key={tag}
													variant="secondary"
													className="hidden max-w-32 min-w-0 truncate sm:inline-flex"
												>
													{/* The row's accessible name reads the tags as words, not run together (A11Y-2). */}
													<span className="sr-only">, </span>
													<span className="truncate">{tag}</span>
												</Badge>
											))}
											{tags.length > 3 && (
												<Badge variant="secondary" className="hidden shrink-0 sm:inline-flex">
													<span className="sr-only">, </span>+{tags.length - 3}
												</Badge>
											)}
											<span aria-hidden className="text-foreground-muted ms-auto shrink-0 sm:hidden">
												{updated.fromNow()}
											</span>
										</div>
									</div>
									{/* WRD-4: an owner says nothing with one account; it is not part of the row's name (A11Y-2). */}
									{!singleUser && (
										<div
											aria-hidden
											className="text-muted-foreground hidden max-w-44 shrink-0 self-center truncate text-right text-caption leading-5 md:block"
										>
											<Tip content={model.user?.email ?? 'Deleted User'} side="top">
												<div className="truncate">
													{capitalizeFirstLetter(model.user?.name ?? model.user?.email ?? 'Deleted User')}
												</div>
											</Tip>
										</div>
									)}
								</>
							);
							return (
								// The row's controls sit beside the button that opens it, not inside it (ACT-7).
								<div
									key={model.id}
									id={`model-item-${model.id}`}
									className={`group flex min-h-8 w-full min-w-0 items-center gap-2 rounded-xl px-2 py-1 ${model.write_access ? 'hover:bg-muted/50' : ''}`}
								>
									{model.write_access ? (
										<RowButton
											className="flex min-w-0 flex-1 items-center gap-2 self-stretch hover:bg-transparent"
											onClick={() => openModel(model)}
										>
											{rowContent}
										</RowButton>
									) : (
										<div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">{rowContent}</div>
									)}

									<div className="ml-2 flex shrink-0 flex-row items-center gap-1.5 self-center">
										{/* LAY-4: below sm the row keeps the menu and switch; New chat moves into the menu. */}
										<Tip content="New chat with this model">
											<Button variant="ghost" size="icon-sm" className="hidden sm:inline-flex" asChild>
												<Link
													to={`${routePaths.home}?model=${encodeURIComponent(model.id)}`}
													aria-label={`New chat with ${model.name}`}
												>
													<SquarePen className="size-4" />
												</Link>
											</Button>
										</Tip>
										<div className="flex shrink-0 flex-row items-center gap-1.5 self-center">
											<DropdownMenu>
												<Tip content="More">
													<DropdownMenuTrigger asChild>
														<Button
															variant="ghost"
															size="icon-sm"
															type="button"
															aria-label="Model Menu"
															onClick={(e) => e.stopPropagation()}
														>
															<MoreHorizontal className="size-4" />
														</Button>
													</DropdownMenuTrigger>
												</Tip>
												<DropdownMenuContent align="end" className="min-w-44">
													<DropdownMenuItem
														className="sm:hidden"
														onSelect={() => navigate(`${routePaths.home}?model=${encodeURIComponent(model.id)}`)}
													>
														<SquarePen />
														New chat
													</DropdownMenuItem>
													{model.write_access && (
														<DropdownMenuItem onSelect={() => openModel(model)}>
															<Pencil />
															Edit
														</DropdownMenuItem>
													)}
													{model.write_access && (
														<DropdownMenuItem onSelect={() => setHidden(model, !hidden)}>
															{hidden ? <Eye /> : <EyeOff />}
															{hidden ? 'Show model' : 'Hide model'}
														</DropdownMenuItem>
													)}
													<DropdownMenuItem onSelect={() => togglePinned(model.id)}>
														{pinned ? <PinOff /> : <Pin />}
														{pinned ? 'Hide from sidebar' : 'Keep in sidebar'}
													</DropdownMenuItem>
													{model.write_access && (
														<DropdownMenuItem onSelect={() => cloneModel(model)}>
															<Copy />
															Clone
														</DropdownMenuItem>
													)}
													<DropdownMenuItem onSelect={() => copyLink(model)}>
														<Link2 />
														Copy link
													</DropdownMenuItem>
													{model.write_access && canExport && (
														<DropdownMenuItem onSelect={() => exportModel(model)}>
															<Download />
															Export
														</DropdownMenuItem>
													)}
													{model.write_access && (
														<>
															<DropdownMenuSeparator />
															<DropdownMenuItem variant="destructive" onSelect={() => setDeleting(model)}>
																<Trash2 />
																Delete
															</DropdownMenuItem>
														</>
													)}
												</DropdownMenuContent>
											</DropdownMenu>
											{model.write_access && (
												<span className="flex h-6 items-center">
													<Switch
														aria-label={`Enable ${model.name}`}
														checked={isActive}
														onCheckedChange={(next) => toggleActive(model, next)}
													/>
												</span>
											)}
										</div>
									</div>
								</div>
							);
						})}
					</div>
				</div>
			)}

			{total > PER_PAGE && (
				<div className="mt-4 mb-2 flex justify-center">
					<PagePagination page={page} count={total} perPage={PER_PAGE} onPageChange={setPage} />
				</div>
			)}
		</div>
	);
}
