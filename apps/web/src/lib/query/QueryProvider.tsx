import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAuthStore } from '@/lib/stores/authStore';

/**
 * The app's QueryClient. networkMode 'always' because the server is on this
 * machine or the LAN and stays reachable while the browser reports offline
 * (navigator.onLine is false), where the default 'online' would pause every
 * query and leave lists loading (#1123). refetchOnReconnect is set to true
 * explicitly: TanStack's default turns it off under networkMode 'always', and
 * lists should still refetch when the connection returns (#981).
 */
export function createQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: {
				networkMode: 'always',
				refetchOnReconnect: true,
				retry: 1,
				refetchOnWindowFocus: false
			},
			mutations: {
				networkMode: 'always'
			}
		}
	});
}

/**
 * One QueryClient per mounted app root (see src/components/App.tsx), not a
 * module singleton -- useState's lazy initializer keeps it stable across
 * re-renders without surviving a real remount, matching TanStack Query's own
 * SSR/StrictMode guidance even though this app has no SSR yet.
 *
 * Signing out and in again does not reload the page, and the keys carry no
 * account, so the cache is emptied when a different account signs in (not at the
 * sign-out: a page closed by it may still save an edit, which builds on what is
 * cached). A request
 * the last one still had under way then answers a query that is no longer in it.
 * The same account keeps what it loaded, as it keeps its drafts (#1061).
 */
export function QueryProvider({ children }: { children: React.ReactNode }) {
	const [client] = useState(createQueryClient);
	useEffect(() => {
		let last = useAuthStore.getState().user?.id;
		// Runs as the session is set, before anything draws for the new account.
		return useAuthStore.subscribe(({ user }) => {
			if (!user || user.id === last) return;
			if (last !== undefined) client.getQueryCache().clear();
			last = user.id;
		});
	}, [client]);

	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
