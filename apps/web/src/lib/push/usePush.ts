import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useAuthStore } from '@/lib/stores/authStore';
import { checkPush } from './device';

/** Keeps this device's notifications right, and opens the chat of one tapped while the app is open (public/sw.js). */
export function usePush() {
	const navigate = useNavigate();
	const userId = useAuthStore((s) => (s.status === 'authenticated' ? s.user?.id : undefined));

	useEffect(() => {
		const { token } = useAuthStore.getState();
		if (!userId || !token) return;
		checkPush(token, userId).catch((error) => console.error('Notifications could not be checked:', error));
	}, [userId]);

	useEffect(() => {
		const worker = navigator.serviceWorker;
		if (!worker) return;
		const onMessage = (event: MessageEvent) => {
			if (event.data?.type !== 'open' || typeof event.data.url !== 'string') return;
			const url = new URL(event.data.url, location.origin);
			if (url.origin === location.origin) void navigate(`${url.pathname}${url.search}`);
		};
		worker.addEventListener('message', onMessage);
		// Messages sent before a listener was there wait for this.
		worker.startMessages();
		return () => worker.removeEventListener('message', onMessage);
	}, [navigate]);
}
