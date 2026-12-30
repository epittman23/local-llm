import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render as rtlRender, waitFor } from '@testing-library/react';
import { type ReactNode, useEffect } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConnectionStore } from './connectionStore';
import { SocketProvider, useSocket, useSocketReady } from './SocketProvider';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn() } }));
const endSessionIfRefused = vi.fn(async () => false);
vi.mock('@/lib/auth/session', () => ({ endSessionIfRefused: () => endSessionIfRefused() }));

let queryClient = new QueryClient();
const render = (ui: React.ReactElement) =>
	rtlRender(ui, {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		)
	});

// #519: the backend joins the user's room while the socket connects, so an
// event can arrive in the same moment. A listener that attaches only after
// that missed it. #674: after a sign-in the listeners mount later still, with
// the app's shell, so the socket waits for the shell to say it is ready.

type Handler = (...args: unknown[]) => void;

/** Enough of a socket.io-client Socket: handlers, and a connect that a server answers at once. */
class FakeSocket {
	handlers = new Map<string, Handler[]>();
	connected = false;
	id = 's1';
	io = { on: vi.fn(), off: vi.fn() };
	on(event: string, h: Handler) {
		this.handlers.set(event, [...(this.handlers.get(event) ?? []), h]);
		return this;
	}
	off(event: string, h: Handler) {
		this.handlers.set(
			event,
			(this.handlers.get(event) ?? []).filter((x) => x !== h)
		);
		return this;
	}
	emit = vi.fn();
	/** Whether the server answers a question asked with timeout(). */
	answers = true;
	timeout = vi.fn(() => ({
		emit: (_event: string, _data: unknown, done: (err: Error | null) => void) =>
			done(this.answers ? null : new Error('operation has timed out'))
	}));
	fire(event: string, ...args: unknown[]) {
		for (const h of this.handlers.get(event) ?? []) h(...args);
	}
	connects = 0;
	/** Connected, then the first event the server sends, with nothing in between. */
	connect() {
		this.connects++;
		if (!slowHandshake) this.answer();
		return this;
	}
	answer() {
		this.connected = true;
		this.fire('connect');
		this.fire('events', { data: { type: 'first' } });
	}
	disconnect = vi.fn(() => {
		const was = this.connected;
		this.connected = false;
		if (was) this.fire('disconnect', 'io client disconnect');
		return this;
	});
}

const made: FakeSocket[] = [];
/** When set, connect() only starts the handshake; the test answers it with answer(). */
let slowHandshake = false;
vi.mock('socket.io-client', () => ({
	io: (_url: unknown, opts: { autoConnect?: boolean }) => {
		const s = new FakeSocket();
		made.push(s);
		// As the real client does: connect on its own unless told not to.
		if (opts?.autoConnect !== false) queueMicrotask(() => s.connect());
		return s;
	}
}));

function Listener({ seen }: { seen: unknown[] }) {
	const { socket } = useSocket();
	useEffect(() => {
		if (!socket) return;
		const on = (e: unknown) => seen.push(e);
		socket.on('events', on);
		return () => void socket.off('events', on);
	}, [socket, seen]);
	return null;
}

/** Stands in for AppShell: says the socket may connect while `on`. */
function Shell({ on = true, children }: { on?: boolean; children?: React.ReactNode }) {
	useSocketReady(on);
	return <>{children}</>;
}

/** The socket the provider last gave its children. */
let current: unknown = 'unset';
function Probe() {
	current = useSocket().socket;
	return null;
}

describe('SocketProvider', () => {
	beforeEach(() => {
		queryClient = new QueryClient();
		useAuthStore.setState({ token: 't' } as never);
	});
	afterEach(() => {
		useAuthStore.setState({ token: null } as never);
		useConnectionStore.setState({ lost: false });
		made.length = 0;
		slowHandshake = false;
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.mocked(toast.success).mockClear();
	});

	it('gives the socket to its children before it connects, so the first event is not lost (#519)', async () => {
		const seen: unknown[] = [];
		render(
			<SocketProvider>
				<Shell>
					<Listener seen={seen} />
				</Shell>
			</SocketProvider>
		);

		await waitFor(() => expect(made[0]?.connected).toBe(true));
		expect(seen).toEqual([{ data: { type: 'first' } }]);
	});

	it('waits for the shell before it connects, so an event sent right after a sign-in is not lost (#674)', async () => {
		const seen: unknown[] = [];
		// The sign-in page: a token, but no shell and no listeners yet.
		const { rerender } = render(<SocketProvider>{null}</SocketProvider>);
		await Promise.resolve();
		expect(made).toHaveLength(1);
		expect(made[0].connected).toBe(false);

		rerender(
			<SocketProvider>
				<Shell>
					<Listener seen={seen} />
				</Shell>
			</SocketProvider>
		);

		await waitFor(() => expect(made[0].connected).toBe(true));
		expect(seen).toEqual([{ data: { type: 'first' } }]);
	});

	it('connects the new socket when the token changes under the shell', async () => {
		render(
			<SocketProvider>
				<Shell>
					<Probe />
				</Shell>
			</SocketProvider>
		);
		await waitFor(() => expect(made[0]?.connected).toBe(true));

		useAuthStore.setState({ token: 't2' } as never);

		await waitFor(() => expect(made[1]?.connected).toBe(true));
		expect(current).toBe(made[1]);
		expect(made[0].disconnect).toHaveBeenCalled();
		expect(made[1].emit).toHaveBeenCalledWith('user-join', { auth: { token: 't2' } });
	});

	it('keeps the socket connected when the shell goes, and does not connect it twice when it returns', async () => {
		const page = (on: boolean) => (
			<SocketProvider>
				<Shell on={on} />
			</SocketProvider>
		);
		const { rerender } = render(page(true));
		await waitFor(() => expect(made[0]?.connected).toBe(true));

		// A public page such as /watch, then back into the app.
		rerender(page(false));
		rerender(page(true));
		await Promise.resolve();

		expect(made).toHaveLength(1);
		expect(made[0].connected).toBe(true);
		expect(made[0].disconnect).not.toHaveBeenCalled();
		expect(made[0].emit.mock.calls.filter(([event]) => event === 'user-join')).toHaveLength(1);
	});

	it('connects once when the shell flickers during the handshake, and keeps one heartbeat', async () => {
		slowHandshake = true;
		// The heartbeat timers (30 s) still running.
		const heartbeats = new Set<unknown>();
		const realSet = globalThis.setInterval;
		const realClear = globalThis.clearInterval;
		vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
			const id = realSet(fn, ms);
			if (ms === 30000) heartbeats.add(id);
			return id;
		}) as typeof setInterval);
		vi.spyOn(globalThis, 'clearInterval').mockImplementation(((id?: ReturnType<typeof setInterval>) => {
			heartbeats.delete(id);
			realClear(id);
		}) as typeof clearInterval);
		const page = (on: boolean) => (
			<SocketProvider>
				<Shell on={on} />
			</SocketProvider>
		);

		const { rerender } = render(page(true));
		rerender(page(false));
		rerender(page(true));
		await Promise.resolve();
		expect(made[0].connects).toBe(1);

		made[0].answer();
		// A second connect ack for the same socket must not start a second heartbeat.
		made[0].fire('connect');
		expect(heartbeats.size).toBe(1);
	});

	it('still joins the user room on connect, with the token', async () => {
		render(
			<SocketProvider>
				<Shell>
					<Listener seen={[]} />
				</Shell>
			</SocketProvider>
		);

		await waitFor(() => expect(made[0]?.connected).toBe(true));
		expect(made[0].emit).toHaveBeenCalledWith('user-join', { auth: { token: 't' } });
	});

	it('disconnects on sign-out and gives its children no socket', async () => {
		render(
			<SocketProvider>
				<Shell>
					<Probe />
				</Shell>
			</SocketProvider>
		);
		await waitFor(() => expect(made[0]?.connected).toBe(true));
		expect(current).toBe(made[0]);

		useAuthStore.setState({ token: null } as never);

		await waitFor(() => expect(current).toBeNull());
		expect(made[0].disconnect).toHaveBeenCalled();
	});

	it('shows the banner for a drop that lasts, then says Reconnected once and refetches what is on screen', async () => {
		const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
		render(
			<SocketProvider>
				<Shell />
			</SocketProvider>
		);
		await waitFor(() => expect(made[0]?.connected).toBe(true));
		// The first connect is not a reconnect: nothing to refetch.
		expect(invalidate).not.toHaveBeenCalled();

		vi.useFakeTimers();
		act(() => {
			made[0].connected = false;
			made[0].fire('disconnect', 'transport close');
		});
		// A blip is not announced.
		act(() => vi.advanceTimersByTime(1000));
		expect(useConnectionStore.getState().lost).toBe(false);
		act(() => vi.advanceTimersByTime(1500));
		expect(useConnectionStore.getState().lost).toBe(true);
		expect(toast.warning).not.toHaveBeenCalled();

		act(() => made[0].answer());
		expect(useConnectionStore.getState().lost).toBe(false);
		expect(toast.success).toHaveBeenCalledTimes(1);
		expect(toast.success).toHaveBeenCalledWith('Reconnected');
		expect(invalidate).toHaveBeenCalledTimes(1);
	});

	it('refetches after a quick reconnect too, without the banner or a toast', async () => {
		const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
		render(
			<SocketProvider>
				<Shell />
			</SocketProvider>
		);
		await waitFor(() => expect(made[0]?.connected).toBe(true));

		act(() => {
			made[0].connected = false;
			made[0].fire('disconnect', 'transport close');
			made[0].answer();
		});

		expect(useConnectionStore.getState().lost).toBe(false);
		expect(toast.success).not.toHaveBeenCalled();
		expect(invalidate).toHaveBeenCalledTimes(1);
	});

	it('shows no banner when this client closed the connection itself', async () => {
		render(
			<SocketProvider>
				<Shell />
			</SocketProvider>
		);
		await waitFor(() => expect(made[0]?.connected).toBe(true));
		vi.useFakeTimers();
		act(() => made[0].fire('disconnect', 'io client disconnect'));
		act(() => vi.advanceTimersByTime(5000));
		expect(useConnectionStore.getState().lost).toBe(false);
	});

	it('ends the session, without the banner, when the server closed the socket over its token', async () => {
		endSessionIfRefused.mockResolvedValueOnce(true);
		render(
			<SocketProvider>
				<Shell />
			</SocketProvider>
		);
		await waitFor(() => expect(made[0]?.connected).toBe(true));
		act(() => {
			made[0].connected = false;
			made[0].fire('disconnect', 'io server disconnect');
		});
		await waitFor(() => expect(endSessionIfRefused).toHaveBeenCalledTimes(1));
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 2500));
		});
		expect(made[0].connects).toBe(1);
		expect(useConnectionStore.getState().lost).toBe(false);
	});

	it('connects again when the server closed the socket but the session still holds (a role change)', async () => {
		endSessionIfRefused.mockResolvedValueOnce(false);
		render(
			<SocketProvider>
				<Shell />
			</SocketProvider>
		);
		await waitFor(() => expect(made[0]?.connected).toBe(true));
		act(() => {
			made[0].connected = false;
			made[0].fire('disconnect', 'io server disconnect');
		});
		await waitFor(() => expect(made[0].connects).toBe(2));
		expect(made[0].connected).toBe(true);
	});

	// A phone freezes the page in the background; on return the connection may be gone without a word.
	describe('when the page comes back on screen', () => {
		const comeBack = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));
		const connected = async () => {
			render(
				<SocketProvider>
					<Shell />
				</SocketProvider>
			);
			await waitFor(() => expect(made[0]?.connected).toBe(true));
		};

		it('keeps a connection the server still answers on', async () => {
			await connected();
			comeBack();
			expect(made[0].timeout).toHaveBeenCalledTimes(1);
			expect(made[0].connects).toBe(1);
		});

		it('connects again when the server does not answer, and catches up', async () => {
			const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
			await connected();
			made[0].answers = false;
			comeBack();
			expect(made[0].disconnect).toHaveBeenCalledTimes(1);
			expect(made[0].connects).toBe(2);
			expect(invalidate).toHaveBeenCalledTimes(1);
			expect(useConnectionStore.getState().lost).toBe(false);
		});

		it('connects at once when the connection is known to be down, and says so if that fails', async () => {
			await connected();
			made[0].connected = false;
			slowHandshake = true;
			vi.useFakeTimers();
			comeBack();
			expect(made[0].timeout).not.toHaveBeenCalled();
			expect(made[0].connects).toBe(2);
			act(() => vi.advanceTimersByTime(2500));
			expect(useConnectionStore.getState().lost).toBe(true);
		});

		it('says so when the server neither answers nor takes a new connection', async () => {
			await connected();
			made[0].answers = false;
			slowHandshake = true;
			vi.useFakeTimers();
			comeBack();
			expect(made[0].connects).toBe(2);
			act(() => vi.advanceTimersByTime(2500));
			expect(useConnectionStore.getState().lost).toBe(true);
		});

		it('connects at once when the connection timed out while the page was away', async () => {
			await connected();
			vi.useFakeTimers();
			// socket.io-client finds the ping expired as it sends, keeps the question back and closes.
			made[0].timeout.mockReturnValueOnce({ emit: () => {} });
			comeBack();
			made[0].connected = false;
			act(() => made[0].fire('disconnect', 'ping timeout'));
			act(() => vi.advanceTimersByTime(1));
			expect(made[0].connects).toBe(2);
		});

		it('does not show the banner from a timer set before the page was frozen', async () => {
			await connected();
			slowHandshake = true;
			vi.useFakeTimers();
			made[0].connected = false;
			act(() => made[0].fire('disconnect', 'transport close'));
			act(() => vi.advanceTimersByTime(1900));
			comeBack();
			act(() => vi.advanceTimersByTime(1900));
			expect(useConnectionStore.getState().lost).toBe(false);
		});

		it('asks when the network comes back too', async () => {
			await connected();
			act(() => void window.dispatchEvent(new Event('online')));
			expect(made[0].timeout).toHaveBeenCalledTimes(1);
		});

		it('leaves the connection alone while hidden, and after signing out', async () => {
			await connected();
			const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
			comeBack();
			visibility.mockRestore();
			expect(made[0].timeout).not.toHaveBeenCalled();
			act(() => useAuthStore.setState({ token: null }));
			comeBack();
			expect(made[0].connects).toBe(1);
		});
	});
});
