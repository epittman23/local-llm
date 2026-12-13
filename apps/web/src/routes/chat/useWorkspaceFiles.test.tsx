import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getWorkspaceTree, WorkspaceRequestError } from '@/lib/apis/sandbox';
import { useAuthStore } from '@/lib/stores/authStore';
import { listedEntry, useWorkspaceFiles } from './useWorkspaceFiles';

vi.mock('@/lib/apis/sandbox', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/apis/sandbox')>()),
	getWorkspaceTree: vi.fn()
}));

const tree = vi.mocked(getWorkspaceTree);
const listing = (path: string, names: [string, 'dir' | 'file'][]) => ({
	path,
	entries: names.map(([name, kind]) => ({ name, kind, size: 10, mtime: 0 })),
	truncated: false
});
const ROOT = listing('/workspace', [
	['data', 'dir'],
	['fit.py', 'file']
]);
const DATA = listing('/workspace/data', [['survey.csv', 'file']]);

let client: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
	client = new QueryClient();
	useAuthStore.setState({ token: 't' });
	tree.mockImplementation(async (_t, _c, path) => (path === '' ? ROOT : DATA));
});
afterEach(() => tree.mockReset());

describe('useWorkspaceFiles', () => {
	it('lists nothing until the tab is shown, and nothing for a new or temporary chat', async () => {
		const { result, rerender } = renderHook(({ active }) => useWorkspaceFiles('c1', active), {
			wrapper,
			initialProps: { active: false }
		});
		renderHook(() => useWorkspaceFiles(null, true), { wrapper });
		const temporary = renderHook(() => useWorkspaceFiles('local:abc', true), { wrapper });
		expect(tree).not.toHaveBeenCalled();
		expect(temporary.result.current.saved).toBe(false);
		expect(result.current.saved).toBe(true);
		rerender({ active: true });
		expect(result.current.folders['']).toEqual({ status: 'loading' });
		await waitFor(() => expect(result.current.folders[''].status).toBe('done'));
		expect(tree).toHaveBeenCalledWith('t', 'c1', '', expect.anything());
		const root = result.current.folders[''];
		expect(root.status === 'done' && root.listing.entries.map((e) => e.path)).toEqual([
			'/workspace/data',
			'/workspace/fit.py'
		]);
	});

	it('lists a folder once when it opens, and keeps it when it closes and opens again', async () => {
		const { result } = renderHook(() => useWorkspaceFiles('c1', true), { wrapper });
		await waitFor(() => expect(result.current.folders[''].status).toBe('done'));
		act(() => result.current.toggle('/workspace/data'));
		expect(result.current.expanded.has('/workspace/data')).toBe(true);
		await waitFor(() => expect(result.current.folders['/workspace/data']?.status).toBe('done'));
		expect(tree).toHaveBeenLastCalledWith('t', 'c1', '/workspace/data', expect.anything());
		act(() => result.current.toggle('/workspace/data'));
		expect(result.current.expanded.has('/workspace/data')).toBe(false);
		act(() => result.current.toggle('/workspace/data'));
		expect(result.current.folders['/workspace/data']?.status).toBe('done');
		expect(tree).toHaveBeenCalledTimes(2);
		// The canvas reads a listed file's size from the tree.
		expect(listedEntry(client, 'c1', '/workspace/data/survey.csv')?.size).toBe(10);
		expect(listedEntry(client, 'c2', '/workspace/data/survey.csv')).toBeNull();
	});

	it('keeps the open folders while the tab is not shown, and starts closed in another chat', async () => {
		const { result, rerender } = renderHook(({ chat, active }) => useWorkspaceFiles(chat, active), {
			wrapper,
			initialProps: { chat: 'c1', active: true }
		});
		await waitFor(() => expect(result.current.folders[''].status).toBe('done'));
		act(() => result.current.toggle('/workspace/data'));
		rerender({ chat: 'c1', active: false });
		expect(result.current.expanded.has('/workspace/data')).toBe(true);
		rerender({ chat: 'c2', active: false });
		expect(result.current.expanded.size).toBe(0);
	});

	it('says a listing failed, with its status, and tries it again', async () => {
		tree.mockRejectedValueOnce(new WorkspaceRequestError(409, 'busy'));
		const { result } = renderHook(() => useWorkspaceFiles('c1', true), { wrapper });
		await waitFor(() => expect(result.current.folders[''].status).toBe('failed'));
		const failed = result.current.folders[''];
		expect(failed.status === 'failed' && (failed.error as WorkspaceRequestError).status).toBe(409);
		// No retry by itself: the server already waited.
		expect(tree).toHaveBeenCalledTimes(1);
		act(() => result.current.retry(''));
		await waitFor(() => expect(result.current.folders[''].status).toBe('done'));
	});

	it('lists every shown folder again on Refresh, keeping the last listing while it does', async () => {
		const { result } = renderHook(() => useWorkspaceFiles('c1', true), { wrapper });
		await waitFor(() => expect(result.current.folders[''].status).toBe('done'));
		act(() => result.current.toggle('/workspace/data'));
		await waitFor(() => expect(result.current.folders['/workspace/data']?.status).toBe('done'));
		tree.mockClear();
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		tree.mockImplementation(async (_t, _c, path) => {
			await held;
			return path === '' ? ROOT : DATA;
		});
		act(() => result.current.refresh());
		await waitFor(() => expect(result.current.refreshing).toBe(true));
		expect(result.current.folders[''].status).toBe('done');
		release();
		await waitFor(() => expect(result.current.refreshing).toBe(false));
		expect(tree.mock.calls.map((c) => c[2]).sort()).toEqual(['', '/workspace/data']);
	});
});
