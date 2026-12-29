// Ports the connection lifecycle from d863707:apps/openwebui/src/routes/+layout.svelte's
// setupSocket() (roughly lines 118-250): same io() options, same auth token,
// same connect/disconnect/reconnect_attempt/reconnect_failed handling and
// heartbeat. Its "Connection lost. Reconnecting..." toast is now a banner that
// stays while the connection is down (connectionStore, ConnectionBanner; FBK-1),
// followed by one "Reconnected" toast (docs/history/code-review.md L12; the
// Svelte app's extra grace period after a tab resumes is left out). Still not ported: the version-mismatch auto-reload
// (needs the WEBUI_VERSION/WEBUI_DEPLOYMENT_ID stores) and the
// websocket_heartbeat_interval config read; the heartbeat runs on the same 30s
// literal the backend itself defaults to when that config value is absent.

import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { toast } from 'sonner';
import { endSessionIfRefused } from '@/lib/auth/session';
import { WEBUI_BASE_URL } from '@/lib/constants';
import { reportPresence } from '@/lib/push/presence';
import { useConnectionStore } from '@/lib/socket/connectionStore';
import { useAuthStore } from '@/lib/stores/authStore';

const HEARTBEAT_INTERVAL_MS = 30000;
/** A drop shorter than this (a quick reconnect) is not worth the banner. */
const DISCONNECT_BANNER_DELAY_MS = 2000;
/** How long the server has to answer when a page that was in the background asks if the connection still works. */
const RESUME_PROBE_MS = 3000;

type SocketContextValue = {
	socket: Socket | null;
	connected: boolean;
	setReady: (ready: boolean) => void;
};

const SocketContext = createContext<SocketContextValue>({ socket: null, connected: false, setReady: () => {} });

export const useSocket = () => useContext(SocketContext);

/**
 * Called by the app's shell (AppShell.tsx) with whether its listeners and its
 * route's are mounted: the socket connects only once they are (#674). Going
 * false later leaves a connected socket as it is.
 */
export function useSocketReady(on: boolean) {
	const { setReady } = useSocket();
	useEffect(() => {
		if (!on) return;
		setReady(true);
		return () => setReady(false);
	}, [on, setReady]);
}

/**
 * Mounted once at the app root (see src/components/App.tsx), inside
 * react-router's persistent root, so the connection survives client-side
 * navigation instead of being torn down and re-established per route.
 *
 * The socket is handed to the children before it connects (#519). The backend
 * joins the user's room while connecting, so an event can arrive right after;
 * a listener attached only once the socket had connected missed it. It
 * connects only once the app's shell says it is ready (useSocketReady), since
 * a sign-in creates the socket on the sign-in page, before the shell and its
 * listeners mount (#674). Until then, as on the public pages, it stays
 * unconnected.
 */
export function SocketProvider({ children }: { children: React.ReactNode }) {
	const token = useAuthStore((state) => state.token);
	const queryClient = useQueryClient();
	const [connected, setConnected] = useState(false);
	const [socket, setSocket] = useState<Socket | null>(null);
	const [ready, setReady] = useState(false);
	// Sockets their own cleanup has closed: never connected after that.
	const closed = useRef(new WeakSet<Socket>());
	// Sockets already told to connect: once is enough, even mid-handshake
	// (socket.connected is still false then), and socket.io reconnects on its own.
	const started = useRef(new WeakSet<Socket>());

	useEffect(() => {
		if (!token) return;

		const socket = io(WEBUI_BASE_URL || undefined, {
			reconnection: true,
			reconnectionDelay: 1000,
			reconnectionDelayMax: 5000,
			randomizationFactor: 0.5,
			path: '/ws/socket.io',
			transports: ['websocket', 'polling'],
			auth: { token },
			// Connected by the effect below, once the shell's listeners are attached.
			autoConnect: false
		});
		setSocket(socket);

		let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
		let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
		let warned = false;
		// Connected at least once: a later connect is a reconnect.
		let wasConnected = false;
		const setLost = useConnectionStore.getState().setLost;
		const clearDisconnectTimer = () => {
			if (disconnectTimer) clearTimeout(disconnectTimer);
			disconnectTimer = null;
		};

		/** When the page last came back on screen and asked whether its connection works. */
		let resumedAt = 0;
		/** Shows the banner if the connection is still down shortly from now. */
		const warnSoon = () => {
			disconnectTimer = setTimeout(() => {
				disconnectTimer = null;
				if (socket.connected || document.visibilityState !== 'visible') return;
				warned = true;
				setLost(true);
			}, DISCONNECT_BANNER_DELAY_MS);
		};

		socket.on('connect_error', (err) => {
			console.log('connect_error', err);
		});

		socket.on('connect', () => {
			console.log('connected', socket.id);
			setConnected(true);
			clearDisconnectTimer();
			setLost(false);
			// Only after the reader saw the banner.
			if (warned) toast.success('Reconnected');
			warned = false;
			// Whatever changed while the connection was down was never pushed:
			// refetch what is on screen, so a list that failed shows again (STA-4).
			if (wasConnected) void queryClient.invalidateQueries();
			wasConnected = true;

			socket.emit('user-join', { auth: { token } });

			// One heartbeat per socket, even if a second connect is acknowledged.
			if (heartbeatInterval) clearInterval(heartbeatInterval);
			heartbeatInterval = setInterval(() => {
				if (socket.connected) {
					socket.emit('heartbeat', {});
				}
			}, HEARTBEAT_INTERVAL_MS);
		});

		// Manager events in socket.io-client v4: registered on `socket.io`, not
		// on the socket, or they never fire.
		const onReconnectAttempt = (attempt: number) => console.log('reconnect_attempt', attempt);
		const onReconnectFailed = () => console.log('reconnect_failed');
		socket.io.on('reconnect_attempt', onReconnectAttempt);
		socket.io.on('reconnect_failed', onReconnectFailed);

		socket.on('disconnect', (reason) => {
			console.log(`Socket ${socket.id} disconnected due to ${reason}`);
			setConnected(false);
			if (heartbeatInterval) {
				clearInterval(heartbeatInterval);
				heartbeatInterval = null;
			}
			// The server closed it: the token expired or was revoked, or the role changed.
			// socket.io-client does not reconnect after that on its own, so either the
			// session ends (the sign-in page says it expired) or the socket connects again.
			if (reason === 'io server disconnect') {
				void endSessionIfRefused().then((ended) => {
					if (!ended && !closed.current.has(socket)) socket.connect();
				});
				return;
			}
			// A connection that dropped, not one this client closed (sign-out, a new token).
			// Once per outage: a failed reconnect attempt can report another disconnect.
			if (reason === 'io client disconnect') return;
			// The page just came back and its connection had timed out meanwhile.
			// After this event the manager plans a retry, which reconnectNow() replaces.
			if (reason === 'ping timeout' && Date.now() - resumedAt < RESUME_PROBE_MS) {
				setTimeout(() => {
					if (!socket.connected && !closed.current.has(socket)) reconnectNow();
				});
			}
			if (!disconnectTimer && !warned) warnSoon();
		});

		// Back on screen, or back online: a phone freezes a page in the
		// background, and its connection can be gone without either end having
		// said so. Ask the server, and connect again at once when it does not
		// answer, rather than wait for the ping timeout and the retry delay. The
		// open chat catches up on `connect` (useChatSession).
		const reconnectNow = () => {
			// A timer from before the freeze is overdue and would show the banner at once.
			clearDisconnectTimer();
			if (!warned) warnSoon();
			// disconnect() drops the retry that is waiting, so connect() starts now.
			socket.disconnect();
			socket.connect();
		};
		const onResume = () => {
			if (document.visibilityState !== 'visible' || !started.current.has(socket) || closed.current.has(socket)) return;
			if (!socket.connected) {
				reconnectNow();
				return;
			}
			resumedAt = Date.now();
			const asked = socket.id;
			socket.timeout(RESUME_PROBE_MS).emit('heartbeat', {}, (err: Error | null) => {
				// Only if it is still the connection that was asked.
				if (err && socket.id === asked && !closed.current.has(socket)) reconnectNow();
			});
		};
		document.addEventListener('visibilitychange', onResume);
		window.addEventListener('online', onResume);
		const stopPresence = reportPresence(socket);

		return () => {
			socket.io.off('reconnect_attempt', onReconnectAttempt);
			socket.io.off('reconnect_failed', onReconnectFailed);
			document.removeEventListener('visibilitychange', onResume);
			window.removeEventListener('online', onResume);
			stopPresence();
			if (heartbeatInterval) clearInterval(heartbeatInterval);
			clearDisconnectTimer();
			setLost(false);
			closed.current.add(socket);
			socket.disconnect();
			setSocket(null);
			setConnected(false);
		};
	}, [token, queryClient]);

	// `ready` is set from the shell's effect, after its children's effects, so
	// by this render every listener under the shell has attached to `socket`.
	useEffect(() => {
		if (!socket || !ready || started.current.has(socket) || closed.current.has(socket)) return;
		started.current.add(socket);
		socket.connect();
	}, [socket, ready]);

	return <SocketContext.Provider value={{ socket, connected, setReady }}>{children}</SocketContext.Provider>;
}
