// Ports d863707:apps/openwebui/src/routes/+layout.svelte's token-expiry/401-detection
// pattern (its `clearExpiredSession`/`checkTokenExpiry`/`isAuthenticatedBackendFetch`/
// `isCurrentSessionUnauthorized`, roughly lines 879-1079), which is genuinely new
// infrastructure for this app rather than a port of any $lib/apis module: the
// SvelteKit app has no shared fetch wrapper either, and Phase 4's own checklist
// (docs/history/migration-plan.md) calls for one. Behavior kept identical, including
// the "Session expired" message (docs/history/code-review.md L12), which is now an
// inline alert on the sign-in page instead of a toast (useAuthGate, AuthPage; FBK-1).

import { getBackendConfig } from '@/lib/apis';
import { getSessionUser, updateUserTimezone, userSignOut } from '@/lib/apis/auths';
import { isServerUnreachable } from '@/lib/apis/errors';
import { forgetOtherUsersDrafts } from '@/lib/chat/drafts';
import { WEBUI_API_BASE_URL, WEBUI_BASE_URL } from '@/lib/constants';
import { forgetThisDevice } from '@/lib/push/device';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { getUserTimezone } from '@/lib/utils/auth-helpers';
import { resetPlaygroundStore } from '@/routes/playground/playgroundStore';

const TOKEN_EXPIRY_BUFFER = 60; // seconds
const TOKEN_CHECK_INTERVAL_MS = 15000;
const SESSION_CHECK_TIMEOUT_MS = 10000;

let tokenTimer: ReturnType<typeof setInterval> | null = null;
let fetchGuardInstalled = false;
let sessionWatchInstalled = false;

/** Why the last session ended, when it ended on its own: read by the route gate and the toaster. */
let endReason: 'expired' | null = null;

/**
 * 'expired' from the moment a session runs out until the next sign-in: the
 * route gate then sends the person to the sign-in page with the reason, which
 * explains it there, and the toaster holds back failures of requests the
 * expired session still made, since that one message already explains them.
 */
export const sessionEndReason = () => endReason;

const resolveFetchUrl = (input: RequestInfo | URL) => {
	if (input instanceof Request) {
		return new URL(input.url, window.location.origin);
	}
	return new URL(input as string | URL, window.location.origin);
};

const resolveFetchHeaders = (input: RequestInfo | URL, init?: RequestInit) => {
	if (init?.headers) {
		return new Headers(init.headers);
	}
	if (input instanceof Request) {
		return input.headers;
	}
	return new Headers();
};

const isAuthenticatedBackendFetch = (input: RequestInfo | URL, init?: RequestInit) => {
	try {
		const requestUrl = resolveFetchUrl(input);
		const backendOrigin = new URL(WEBUI_BASE_URL || '/', window.location.origin).origin;

		return requestUrl.origin === backendOrigin && resolveFetchHeaders(input, init).has('authorization');
	} catch {
		return false;
	}
};

const isCurrentSessionUnauthorized = async (originalFetch: typeof fetch) => {
	return originalFetch(`${WEBUI_API_BASE_URL}/auths/`, {
		method: 'GET',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${localStorage.token}`
		},
		credentials: 'include',
		// A server that hangs is not a refusal: give up and keep the session.
		signal: AbortSignal.timeout(SESSION_CHECK_TIMEOUT_MS)
	})
		.then((res) => res.status === 401)
		.catch(() => false);
};

const stopTokenTimer = () => {
	if (tokenTimer) {
		clearInterval(tokenTimer);
		tokenTimer = null;
	}
};

/**
 * Clears the session and signs out, as if the token had expired server-side.
 * Also while the session is still being restored: a stored token the server
 * refuses on a cold load is a session that ran out too, and the sign-in page
 * says so (FBK-1). Someone who never signed in has no token, so never sees it.
 */
export const clearExpiredSession = () => {
	// Already signed out (e.g. several 401s at once): nothing left to clear.
	const { status } = useAuthStore.getState();
	if (status === 'anonymous' || (status === 'pending' && !localStorage.getItem('token'))) return;

	stopTokenTimer();
	// Before the session is cleared: clearing it is what wakes the route gate.
	endReason = 'expired';
	useAuthStore.getState().clearSession();
	localStorage.removeItem('token');
	// The Playground's work is the account's, not the next one's.
	resetPlaygroundStore();
	// Clears the OAuth token cookie so /auth doesn't auto-login and redirect-loop.
	document.cookie = 'token=; Max-Age=0; path=/';
	// The unsent drafts stay, so the sign-in page's "continue where you left off" holds (#1061).
	userSignOut({ keepDrafts: true }).catch((error) => {
		console.error('Error signing out expired session:', error);
	});
};

/**
 * Ends the session if the server now refuses its token (expired, or revoked
 * by a sign-out elsewhere); true when it did. Called when the server closes
 * the socket, which it does for exactly those reasons and for a role change.
 */
export const endSessionIfRefused = async () => {
	if (!localStorage.token || !(await isCurrentSessionUnauthorized(fetch))) return false;
	clearExpiredSession();
	return true;
};

/**
 * A voluntary sign-out, as opposed to clearExpiredSession's involuntary one.
 * `revoked` when the server has already ended the session and forgotten its
 * devices (a changed password): asking it again would read as an expired one.
 */
export const signOut = async ({ revoked = false } = {}) => {
	stopTokenTimer();
	endReason = null;
	// While the token still works: a device someone signed out on is not told about their replies.
	await forgetThisDevice(revoked ? null : useAuthStore.getState().token);
	useAuthStore.getState().clearSession();
	localStorage.removeItem('token');
	resetPlaygroundStore();
	document.cookie = 'token=; Max-Age=0; path=/';
	await userSignOut().catch((error) => {
		console.error('Error signing out:', error);
	});
};

const checkTokenExpiry = () => {
	const exp = useAuthStore.getState().user?.expires_at;
	if (!exp) return;

	const now = Math.floor(Date.now() / 1000);
	if (now >= exp - TOKEN_EXPIRY_BUFFER) {
		clearExpiredSession();
	}
};

/**
 * Runs the expiry check whenever there is a session, however it was set:
 * restored here in initAuth, or signed in later from /auth without a reload
 * (docs/history/bug-review-2026-09-27.md L4). Installed once per page load.
 */
const installSessionWatch = () => {
	if (sessionWatchInstalled) return;
	sessionWatchInstalled = true;
	useAuthStore.subscribe((state, prev) => {
		if (state.status === prev.status && state.token === prev.token) return;
		stopTokenTimer();
		if (state.status === 'authenticated') {
			endReason = null;
			// Drafts kept through an expiry belong to whoever was signed in: another account does not get them.
			if (state.user?.id) forgetOtherUsersDrafts(state.user.id);
			tokenTimer = setInterval(checkTokenExpiry, TOKEN_CHECK_INTERVAL_MS);
		}
	});
};

/** Installs the global 401-detection wrapper exactly once per page load. */
const installAuthFetchGuard = () => {
	if (fetchGuardInstalled || typeof window === 'undefined') return;
	fetchGuardInstalled = true;

	const originalFetch = window.fetch.bind(window);
	window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const response = await originalFetch(input, init);

		if (
			response.status === 401 &&
			localStorage.token &&
			isAuthenticatedBackendFetch(input, init) &&
			(await isCurrentSessionUnauthorized(originalFetch))
		) {
			clearExpiredSession();
		}

		return response;
	};
};

/**
 * Bootstraps the session from localStorage.token: fetches the current user,
 * populates useAuthStore, starts the expiry-check timer, and installs the
 * fetch guard. Safe to call once from the app root. Returns a cleanup
 * function that stops the timer (the fetch guard and its module-level
 * dedup flag are process-lifetime, matching the SvelteKit app's own
 * per-page-load `window.fetch` patch).
 */
export const initAuth = async () => {
	installAuthFetchGuard();
	installSessionWatch();

	// Fetched unconditionally, before any session check -- matching
	// +layout.svelte's own onMount exactly (getBackendConfig() runs first
	// thing, session or not: "Initialize i18n even if we didn't get a
	// backend config, so /error can show something that's not undefined").
	// This was wrongly gated behind a successful session restore until
	// Phase 6 needed it: main.py's own /api/config groups `auth`,
	// `enable_login_form`, `enable_signup`, and `oauth`/
	// `onboarding` under "Public: required by login/signup page pre-auth"
	// (read directly, not inferred) -- an anonymous visitor landing on
	// /auth needs exactly these fields before any session exists, and the
	// old gated-fetch version never gave them one.
	try {
		const backendConfig = await getBackendConfig();
		if (backendConfig) {
			useConfigStore.getState().setConfig(backendConfig);
		}
	} catch (error) {
		console.error('Failed to load backend config:', error);
	}

	const token = localStorage.getItem('token');
	if (!token) {
		useAuthStore.getState().clearSession();
		return () => stopTokenTimer();
	}

	try {
		const sessionUser = await getSessionUser(token);
		// Refetch once signed in, as +layout.svelte does: the first fetch may
		// have been anonymous (no `token` cookie yet -- the session call above
		// sets it), and that config lacks every per-user feature flag, so
		// FeatureGate would send /notes, /calendar, ... home. Done before
		// setSession so no gate ever sees a user with the anonymous config.
		const userConfig = await getBackendConfig().catch(() => null);
		if (userConfig) useConfigStore.getState().setConfig(userConfig);
		// On every load, as the original did, not only at sign-in (#324): a
		// restored session kept the zone of the last sign-in, which recurring
		// events and automation schedules are expanded in. Before the session is
		// set, so the first page's requests already use it; it never throws.
		const timezone = getUserTimezone();
		if (timezone) await updateUserTimezone(token, timezone);
		useAuthStore.getState().setSession(token, sessionUser);
	} catch (error) {
		console.error('Failed to restore session:', error);
		useAuthStore.getState().clearSession();
		// A server that could not be reached said nothing about the token:
		// keep it, so the next load (the error page's Check Again) signs
		// straight back in. Only a refusal ends the session.
		if (!isServerUnreachable(error)) localStorage.removeItem('token');
		return () => stopTokenTimer();
	}

	// The expiry timer was started by installSessionWatch when setSession ran.
	return () => stopTokenTimer();
};
