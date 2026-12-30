import type { Socket } from 'socket.io-client';
import { thisDeviceId } from './device';

/** The server counts a report for 12 s (utils/push_notifications.py's ON_SCREEN_SECONDS), so two may be lost. */
export const REPORT_MS = 5000;

const USES = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;

/**
 * Tells the server whether this page is on screen and how long ago it was
 * used, so the phone in someone's pocket is told about a reply and the one
 * in their hand is not. Returns what stops it.
 */
export function reportPresence(socket: Pick<Socket, 'connected' | 'emit' | 'on' | 'off'>): () => void {
	let usedAt = Date.now();
	const onUse = () => {
		usedAt = Date.now();
	};
	const report = () => {
		// Not kept for later: by then it would be wrong.
		if (!socket.connected) return;
		socket.emit('page_state', {
			visible: document.visibilityState === 'visible',
			idle: Math.max(0, Date.now() - usedAt) / 1000,
			device: thisDeviceId()
		});
	};
	const onVisibility = () => {
		// Coming back to the page is using it.
		if (document.visibilityState === 'visible') onUse();
		report();
	};
	const timer = setInterval(() => {
		if (document.visibilityState === 'visible') report();
	}, REPORT_MS);
	for (const use of USES) window.addEventListener(use, onUse, { capture: true, passive: true });
	document.addEventListener('visibilitychange', onVisibility);
	socket.on('connect', report);
	report();
	return () => {
		clearInterval(timer);
		for (const use of USES) window.removeEventListener(use, onUse, { capture: true });
		document.removeEventListener('visibilitychange', onVisibility);
		socket.off('connect', report);
	};
}
