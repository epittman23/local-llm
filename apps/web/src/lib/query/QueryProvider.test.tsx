import { onlineManager, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signOut } from '@/lib/auth/session';
import { type SessionUser, useAuthStore } from '@/lib/stores/authStore';
import { createQueryClient, QueryProvider } from './QueryProvider';

vi.mock('@/lib/apis/auths', () => ({
	getSessionUser: vi.fn(),
	updateUserTimezone: vi.fn(),
	userSignOut: vi.fn(async () => null)
}));
vi.mock('@/lib/push/device', () => ({ forgetThisDevice: vi.fn(async () => undefined) }));

afterEach(() => onlineManager.setOnline(true));

function Probe({ queryFn }: { queryFn: () => Promise<string> }) {
	const { data } = useQuery({ queryKey: ['probe'], queryFn });
	return <p>{data ?? 'loading'}</p>;
}

const show = (queryFn: () => Promise<string>) => {
	const client = createQueryClient();
	render(
		<QueryClientProvider client={client}>
			<Probe queryFn={queryFn} />
		</QueryClientProvider>
	);
};

describe('createQueryClient (#1123)', () => {
	it("never pauses queries or mutations for the browser's offline state", () => {
		const defaults = createQueryClient().getDefaultOptions();
		expect(defaults.queries?.networkMode).toBe('always');
		expect(defaults.mutations?.networkMode).toBe('always');
		expect(defaults.queries?.refetchOnReconnect).toBe(true);
		expect(defaults.queries?.retry).toBe(1);
		expect(defaults.queries?.refetchOnWindowFocus).toBe(false);
	});

	it('runs a query while the browser is offline', async () => {
		onlineManager.setOnline(false);
		show(() => Promise.resolve('loaded'));
		expect(await screen.findByText('loaded')).toBeInTheDocument();
	});

	it('still refetches an active query when the connection comes back (#981)', async () => {
		const queryFn = vi.fn().mockResolvedValue('loaded');
		onlineManager.setOnline(false);
		show(queryFn);
		await screen.findByText('loaded');
		expect(queryFn).toHaveBeenCalledTimes(1);

		act(() => onlineManager.setOnline(true));
		await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
	});
});

/** A page that needs an account, as the route gate shows it, with a list that stays fresh for good. */
function Page({ load }: { load: (token: string) => Promise<string> }) {
	const token = useAuthStore((s) => s.token);
	return token ? <List load={() => load(token)} /> : <p>signed out</p>;
}
function List({ load }: { load: () => Promise<string> }) {
	const { data } = useQuery({ queryKey: ['mine'], queryFn: load, staleTime: Infinity });
	return <p>{data ?? 'loading'}</p>;
}

describe('the cache when the account changes', () => {
	const user = (id: string) => ({ id, name: id }) as SessionUser;
	const signIn = (id: string) => act(() => useAuthStore.getState().setSession(`token-${id}`, user(id)));
	const open = (load: (token: string) => Promise<string>) =>
		render(
			<QueryProvider>
				<Page load={load} />
			</QueryProvider>
		);

	beforeEach(() => useAuthStore.setState({ status: 'pending', token: null, user: null }));

	it.each([
		['a chosen sign-out', () => signOut()],
		['a session that ran out', async () => useAuthStore.getState().clearSession()]
	])('shows the next account nothing of the last one after %s', async (_how, end) => {
		const load = vi.fn(async (token: string) => `list of ${token}`);
		open(load);
		signIn('alice');
		expect(await screen.findByText('list of token-alice')).toBeInTheDocument();
		await act(end);
		expect(screen.getByText('signed out')).toBeInTheDocument();
		signIn('bob');
		expect(screen.queryByText('list of token-alice')).toBeNull();
		expect(await screen.findByText('list of token-bob')).toBeInTheDocument();
	});

	it('does not let a request the last account still had under way answer for the next one', async () => {
		const answers: Record<string, (v: string) => void> = {};
		open((token) => new Promise((resolve) => (answers[token] = resolve)));
		signIn('alice');
		await act(() => signOut());
		signIn('bob');
		await waitFor(() => expect(answers['token-bob']).toBeDefined());
		await act(async () => answers['token-alice']('of alice'));
		expect(screen.getByText('loading')).toBeInTheDocument();
		await act(async () => answers['token-bob']('of bob'));
		expect(await screen.findByText('of bob')).toBeInTheDocument();
	});

	it('keeps what the same account loaded when it signs in again', async () => {
		const load = vi.fn(async (token: string) => `list of ${token}`);
		open(load);
		signIn('alice');
		await screen.findByText('list of token-alice');
		act(() => useAuthStore.getState().clearSession());
		signIn('alice');
		expect(screen.getByText('list of token-alice')).toBeInTheDocument();
		expect(load).toHaveBeenCalledTimes(1);
	});
});
