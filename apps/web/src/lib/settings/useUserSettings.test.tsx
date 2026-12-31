import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/lib/stores/authStore';
import { useUserSettings } from './userSettings';

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('@/lib/apis/users', () => ({ getUserSettings: api.get, updateUserSettings: api.update }));

let saved: Record<string, unknown>;
let finish: ((ok?: boolean) => void)[];
beforeEach(() => {
	vi.clearAllMocks();
	useAuthStore.setState({ token: 't' } as never);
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
