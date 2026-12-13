import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getChatSubagents } from '@/lib/apis/chats';
import { parseContextReading } from '@/lib/chat/contextMeter';
import { useAuthStore } from '@/lib/stores/authStore';
import { applySubagentEvent, SUBAGENTS_POLL_MS, useSubagents } from './useSubagents';

vi.mock('@/lib/apis/chats', () => ({ getChatSubagents: vi.fn() }));

const reading = (used: number) => ({ used, window: 65536, threshold: null, breakdown: { messages: used } });
const row = (id: string, state: string, context: unknown = null) => ({
	id,
	title: `Sub-agent: ${id}`,
	task: id,
	mode: 'foreground',
	state,
	started_at: 1_765_000_000,
	duration: 10,
	context,
	last_step: null
});

let client: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	useAuthStore.setState({ token: 't' });
});
afterEach(() => {
	vi.useRealTimers();
	vi.mocked(getChatSubagents).mockReset();
});

describe('useSubagents', () => {
	it("lists the chat's sub-agents and counts the running ones", async () => {
		vi.mocked(getChatSubagents).mockResolvedValue([row('b', 'running'), row('a', 'done')]);
		const { result } = renderHook(() => useSubagents('c1'), { wrapper });
		expect(result.current.loading).toBe(true);
		await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual(['b', 'a']));
		expect(result.current).toMatchObject({ running: 1, loading: false, failed: false });
		expect(getChatSubagents).toHaveBeenCalledWith('t', 'c1');
	});

	it('asks nothing for a new or temporary chat', () => {
		const { result } = renderHook(() => useSubagents(null), { wrapper });
		renderHook(() => useSubagents('local:abc'), { wrapper });
		expect(getChatSubagents).not.toHaveBeenCalled();
		expect(result.current).toMatchObject({ rows: [], loading: false, failed: false });
	});

	it('says the list failed, and tries again', async () => {
		vi.mocked(getChatSubagents)
			.mockRejectedValueOnce('Server down')
			.mockResolvedValueOnce([row('a', 'done')]);
		const { result } = renderHook(() => useSubagents('c1'), { wrapper });
		await waitFor(() => expect(result.current.failed).toBe(true));
		expect(result.current.error).toBe('Server down');
		act(() => result.current.refetch());
		await waitFor(() => expect(result.current.rows).toHaveLength(1));
		expect(result.current.failed).toBe(false);
	});

	it('changes a row as its event arrives, then refetches, keeping the reading the refetch lacks', async () => {
		vi.mocked(getChatSubagents).mockResolvedValue([row('a', 'running')]);
		const { result } = renderHook(() => useSubagents('c1'), { wrapper });
		await waitFor(() => expect(result.current.rows).toHaveLength(1));
		let answer!: (v: unknown) => void;
		vi.mocked(getChatSubagents).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				})
		);
		const context = parseContextReading(reading(30000)) ?? undefined;
		act(() => applySubagentEvent(client, 'c1', { id: 'a', state: 'done', context }));
		// At once, while the refetch has not answered.
		await waitFor(() => expect(result.current.rows[0]).toMatchObject({ state: 'done', context: { used: 30000 } }));
		expect(result.current.running).toBe(0);
		await waitFor(() => expect(getChatSubagents).toHaveBeenCalledTimes(2));
		await act(async () => answer([row('a', 'done'), row('new', 'running')]));
		await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual(['a', 'new']));
		expect(result.current.rows[0].context?.used).toBe(30000);
	});

	it('patches a reading alone in place without refetching', async () => {
		vi.mocked(getChatSubagents).mockResolvedValue([row('a', 'running')]);
		const { result } = renderHook(() => useSubagents('c1'), { wrapper });
		await waitFor(() => expect(result.current.rows).toHaveLength(1));
		const context = parseContextReading(reading(12000)) ?? undefined;
		act(() => applySubagentEvent(client, 'c1', { id: 'a', context }));
		await waitFor(() => expect(result.current.rows[0].context?.used).toBe(12000));
		expect(getChatSubagents).toHaveBeenCalledTimes(1);
		// A sub-agent the list does not have yet is fetched.
		act(() => applySubagentEvent(client, 'c1', { id: 'b', context }));
		await waitFor(() => expect(getChatSubagents).toHaveBeenCalledTimes(2));
	});

	it('refetches every 10 s while one runs, and stops once none does', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.mocked(getChatSubagents).mockResolvedValue([row('a', 'running')]);
		const { result } = renderHook(() => useSubagents('c1'), { wrapper });
		await waitFor(() => expect(result.current.running).toBe(1));
		expect(getChatSubagents).toHaveBeenCalledTimes(1);
		vi.mocked(getChatSubagents).mockResolvedValue([row('a', 'done')]);
		await act(async () => vi.advanceTimersByTimeAsync(SUBAGENTS_POLL_MS));
		await waitFor(() => expect(result.current.running).toBe(0));
		expect(getChatSubagents).toHaveBeenCalledTimes(2);
		await act(async () => vi.advanceTimersByTimeAsync(SUBAGENTS_POLL_MS * 3));
		expect(getChatSubagents).toHaveBeenCalledTimes(2);
	});

	it("starts clean on another chat: one chat's rows are not another's", async () => {
		vi.mocked(getChatSubagents).mockImplementation(async (_t, id) => (id === 'c1' ? [row('a', 'done')] : []));
		const { result, rerender } = renderHook(({ id }) => useSubagents(id), { wrapper, initialProps: { id: 'c1' } });
		await waitFor(() => expect(result.current.rows).toHaveLength(1));
		rerender({ id: 'c2' });
		expect(result.current.rows).toEqual([]);
		await waitFor(() => expect(result.current.loading).toBe(false));
		expect(result.current.rows).toEqual([]);
	});
});
