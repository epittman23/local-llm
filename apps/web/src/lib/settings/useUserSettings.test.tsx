import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/lib/stores/authStore';
import { useUserSettings } from './userSettings';

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('@/lib/apis/users', () => ({ getUserSettings: api.get, updateUserSettings: api.update }));

let saved: Record<string, unknown>;
let finish: ((ok?: boolean) => void)[];
beforeEach(() => {
	vi.clearAllMocks();
	useAuthStore.setState({ token: 't', user: null } as never);
	saved = { theme: 'dark' };
	finish = [];
	api.get.mockImplementation(async () => ({ ui: saved }));
	api.update.mockImplementation(
		(_token: string, { ui }: { ui: Record<string, unknown> }) =>
			new Promise<void>((resolve, reject) =>
				finish.push((ok = true) => {
					if (!ok) return reject('nope');
					saved = ui;
					resolve();
				})
			)
	);
});

async function load() {
	const client = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const { result } = renderHook(() => useUserSettings(), { wrapper });
	await waitFor(() => expect(result.current.settings).toEqual({ theme: 'dark' }));
	return result;
}

it('sends quick saves one at a time, in order, and never shows an older one over a newer', async () => {
	const result = await load();

	// The second comes before the first is drawn, and still builds on it.
	const { update } = result.current;
	await act(async () => {
		void update({ n: 1 });
		void update(({ n }) => ({ n: Number(n) + 1 }));
	});
	await waitFor(() => expect(result.current.settings).toEqual({ theme: 'dark', n: 2 }));
	expect(api.update).toHaveBeenCalledTimes(1);

	await act(async () => finish[0]());
	await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
	// The first save did not reload the settings, which still held n: 1.
	expect(api.get).toHaveBeenCalledTimes(1);
	expect(result.current.settings).toEqual({ theme: 'dark', n: 2 });

	await act(async () => finish[1]());
	await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
	expect(saved).toEqual({ theme: 'dark', n: 2 });
	expect(result.current.settings).toEqual({ theme: 'dark', n: 2 });
});

it('undoes only the save that failed, keeping the ones after it', async () => {
	const result = await load();
	const failed = vi.fn();
	await act(async () => {
		result.current.update({ a: 1 }).catch(failed);
		void result.current.update({ b: 1 });
	});
	await act(async () => finish[0](false));
	expect(failed).toHaveBeenCalledWith('nope');
	await waitFor(() => expect(result.current.settings).toEqual({ theme: 'dark', b: 1 }));
	// A third, made while the second is on its way, loses neither it nor brings the first back.
	await act(async () => void result.current.update({ c: 1 }));
	await act(async () => finish[1]());
	expect(saved).toEqual({ theme: 'dark', b: 1 });
	await waitFor(() => expect(api.update).toHaveBeenCalledTimes(3));
	await act(async () => finish[2]());
	expect(saved).toEqual({ theme: 'dark', b: 1, c: 1 });
	await waitFor(() => expect(result.current.settings).toEqual(saved));
});

it('goes back to what the server holds when every save fails', async () => {
	const result = await load();
	await act(async () => {
		result.current.update({ a: 1 }).catch(() => {});
		result.current.update({ b: 1 }).catch(() => {});
	});
	api.get.mockRejectedValue('down');
	await act(async () => finish[0](false));
	await waitFor(() => expect(finish).toHaveLength(2));
	await act(async () => finish[1](false));
	await waitFor(() => expect(result.current.settings).toEqual({ theme: 'dark' }));
});

it("keeps one account's saves out of the next account's settings, and the other way round", async () => {
	const held: Record<string, Record<string, unknown>> = { a: { of: 'alice' }, b: { of: 'bob' } };
	api.get.mockImplementation(async (token: string) => ({ ui: held[token] }));
	useAuthStore.setState({ token: 'a', user: { id: 'alice' } } as never);
	const client = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const alice = renderHook(() => useUserSettings(), { wrapper });
	await waitFor(() => expect(alice.result.current.settings).toEqual({ of: 'alice' }));
	// Two saves: one on its way when Alice signs out, one waiting for it.
	await act(async () => {
		void alice.result.current.update({ n: 1 });
		void alice.result.current.update({ m: 1 });
	});
	alice.unmount();
	useAuthStore.setState({ token: null, user: null } as never);
	client.getQueryCache().clear();
	useAuthStore.setState({ token: 'b', user: { id: 'bob' } } as never);
	const bob = renderHook(() => useUserSettings(), { wrapper });
	await waitFor(() => expect(bob.result.current.settings).toEqual({ of: 'bob' }));
	await act(async () => void bob.result.current.update({ k: 1 }));

	const seen: unknown[] = [];
	client.getQueryCache().subscribe(() => seen.push(client.getQueryData(['user-settings'])));
	for (let i = 0; i < 3; i++) {
		await waitFor(() => expect(finish.length).toBeGreaterThan(i));
		await act(async () => finish[i]());
	}
	const sent = (token: string) => api.update.mock.calls.filter(([t]) => t === token).map(([, body]) => body.ui);
	expect(sent('a')).toEqual([
		{ of: 'alice', n: 1 },
		{ of: 'alice', n: 1, m: 1 }
	]);
	expect(sent('b')).toEqual([{ of: 'bob', k: 1 }]);
	expect(seen.filter((ui) => (ui as { of?: string } | undefined)?.of === 'alice')).toEqual([]);
});

it('saves nothing when the settings it would build on are gone', async () => {
	const client = new QueryClient();
	const { result } = renderHook(() => useUserSettings(), {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
	});
	await waitFor(() => expect(result.current.settings).toEqual({ theme: 'dark' }));
	const { update } = result.current;
	client.getQueryCache().clear();
	await expect(update({ n: 1 })).rejects.toThrow('nothing was saved');
	expect(api.update).not.toHaveBeenCalled();
});

describe('a change made as the session ends', () => {
	const signIn = (token: string, id: string) => useAuthStore.setState({ token, user: { id } } as never);
	const signOut = () => useAuthStore.setState({ token: null, user: null } as never);
	const start = async () => {
		signIn('a', 'alice');
		const client = new QueryClient();
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
		const page = renderHook(() => useUserSettings(), { wrapper });
		await waitFor(() => expect(page.result.current.settings).toEqual({ theme: 'dark' }));
		// As a page holds it: the function of its last render, called while it closes.
		const { update } = page.result.current;
		page.unmount();
		return { client, wrapper, update };
	};

	it('is saved whole, and shown when the same account is back before it lands', async () => {
		const { wrapper, update } = await start();
		signOut();
		await act(async () => void update({ n: 1 }));
		expect(api.update).toHaveBeenCalledWith('a', { ui: { theme: 'dark', n: 1 } });
		signIn('a2', 'alice');
		const back = renderHook(() => useUserSettings(), { wrapper });
		// Its load is answered before the save lands, so with the old settings.
		await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
		await act(async () => finish[0]());
		await waitFor(() => expect(back.result.current.settings).toEqual({ theme: 'dark', n: 1 }));
		expect(api.get).toHaveBeenCalledTimes(3);
	});

	it("is refused once another account is signed in, whose settings it would send as the first one's", async () => {
		const { client, update } = await start();
		signIn('b', 'bob');
		client.setQueryData(['user-settings'], { of: 'bob' });
		await expect(update({ n: 1 })).rejects.toThrow('nothing was saved');
		expect(api.update).not.toHaveBeenCalled();
	});
});
