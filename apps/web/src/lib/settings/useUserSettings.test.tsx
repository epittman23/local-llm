import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useAuthStore } from '@/lib/stores/authStore';
import { useUserSettings } from './userSettings';

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('@/lib/apis/users', () => ({ getUserSettings: api.get, updateUserSettings: api.update }));

it('sends quick saves one at a time, in order, and never shows an older one over a newer', async () => {
	useAuthStore.setState({ token: 't' } as never);
	let saved: Record<string, unknown> = { theme: 'dark' };
	api.get.mockImplementation(async () => ({ ui: saved }));
	const finish: (() => void)[] = [];
	api.update.mockImplementation(
		(_token: string, { ui }: { ui: Record<string, unknown> }) =>
			new Promise<void>((resolve) =>
				finish.push(() => {
					saved = ui;
					resolve();
				})
			)
	);
	const client = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const { result } = renderHook(() => useUserSettings(), { wrapper });
	await waitFor(() => expect(result.current.settings).toEqual({ theme: 'dark' }));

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
