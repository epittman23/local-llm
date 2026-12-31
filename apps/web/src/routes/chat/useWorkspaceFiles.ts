import { type QueryClient, useQueries, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { getWorkspaceTree } from '@/lib/apis/sandbox';
import { isTemporaryChatId } from '@/lib/chat/request';
import { parseWorkspaceListing, ROOT_PATH, type WorkspaceEntry, type WorkspaceListing } from '@/lib/chat/workspaceTree';
import { useAuthStore } from '@/lib/stores/authStore';

/** One folder of the Files section: being listed, listed (and perhaps being listed again), or refused. */
export type FolderState =
	| { status: 'loading' }
	| { status: 'failed'; error: unknown; retrying: boolean }
	/** `error` is a later listing's failure: the last listing stays on screen, with the failure above it. */
	| { status: 'done'; listing: WorkspaceListing; refreshing: boolean; error: unknown };

export const workspaceTreeKey = (chatId: string | null, path: string) => ['workspace-tree', chatId, path] as const;

/** The listed entry at `path`, from any folder of the chat's tree already listed; null when none has it. */
export function listedEntry(client: QueryClient, chatId: string | null, path: string): WorkspaceEntry | null {
	for (const [, listing] of client.getQueriesData<WorkspaceListing>({ queryKey: ['workspace-tree', chatId] })) {
		const entry = listing?.entries.find((e) => e.path === path);
		if (entry) return entry;
	}
	return null;
}

/**
 * The Files section's tree for the chat on screen (docs/plans/chat-visibility.md,
 * Phase 4). Lives with the chat page, not the panel, so the folders opened and
 * their listings survive the panel closing while a file is shown in the canvas.
 * Listings are cached per folder and never refetched by themselves: only
 * Refresh and Try again ask again. Nothing is listed until it is asked for
 * (`active`), since the first listing may start a stopped sandbox; a chat
 * switch starts with the root closed.
 */
export function useWorkspaceFiles(chatId: string | null, active: boolean) {
	const token = useAuthStore((s) => s.token) ?? '';
	const client = useQueryClient();
	const [open, setOpen] = useState<{ chatId: string | null; paths: string[] }>({ chatId, paths: [] });
	const expandedPaths = open.chatId === chatId ? open.paths : [];
	const saved = Boolean(chatId) && !isTemporaryChatId(chatId ?? '');
	const enabled = active && saved;
	const paths = useMemo(() => [ROOT_PATH, ...expandedPaths], [expandedPaths]);
	const results = useQueries({
		queries: paths.map((path) => ({
			queryKey: workspaceTreeKey(chatId, path),
			queryFn: async ({ signal }: { signal: AbortSignal }) =>
				parseWorkspaceListing(await getWorkspaceTree(token, chatId ?? '', path, signal), path),
			enabled,
			staleTime: Number.POSITIVE_INFINITY,
			// A busy workspace already waited 10 s on the server: asking again is the person's choice.
			retry: false,
			refetchOnWindowFocus: false
		}))
	});
	const folders: Record<string, FolderState> = {};
	paths.forEach((path, i) => {
		const r = results[i];
		if (!r) return;
		if (r.data) folders[path] = { status: 'done', listing: r.data, refreshing: r.isFetching, error: r.error };
		else if (r.isError) folders[path] = { status: 'failed', error: r.error, retrying: r.isFetching };
		else folders[path] = { status: 'loading' };
	});
	const toggle = useCallback(
		(path: string) =>
			setOpen((prev) => {
				const current = prev.chatId === chatId ? prev.paths : [];
				return {
					chatId,
					paths: current.includes(path) ? current.filter((p) => p !== path) : [...current, path]
				};
			}),
		[chatId]
	);
	const retry = useCallback(
		(path: string) => void client.refetchQueries({ queryKey: workspaceTreeKey(chatId, path), exact: true }),
		[client, chatId]
	);
	const refresh = useCallback(
		() => void client.invalidateQueries({ queryKey: ['workspace-tree', chatId] }),
		[client, chatId]
	);
	return {
		saved,
		folders,
		expanded: new Set(expandedPaths),
		refreshing: results.some((r) => r.isFetching),
		toggle,
		retry,
		refresh
	};
}
