// The app's service worker: it shows notifications and opens the chat a tap
// asks for, and nothing else. It has no `fetch` handler, so it never serves
// an old build (docs/plans/mobile-app.md, phase 3).

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** A path of this app, whatever the message says. */
const ownUrl = (path) => {
	try {
		const url = new URL(path, self.location.origin);
		if (url.origin === self.location.origin) return url.href;
	} catch {
		// Not a URL: the app's first page.
	}
	return `${self.location.origin}/`;
};

self.addEventListener('push', (event) => {
	let message = {};
	try {
		message = event.data?.json() ?? {};
	} catch {
		// Unreadable: still shown, because iOS withdraws permission from an app that shows nothing.
	}
	event.waitUntil(
		self.registration.showNotification(String(message.title || 'local-llm'), {
			body: String(message.body || 'Something finished'),
			// A later one about the same chat takes this one's place.
			tag: message.tag ? String(message.tag) : undefined,
			// And alerts again, which a replaced one otherwise does not. Without a tag it is an error.
			renotify: Boolean(message.tag),
			icon: '/icon-512.png',
			data: { url: ownUrl(message.url || '/') }
		})
	);
});

self.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const url = ownUrl(event.notification.data?.url || '/');
	event.waitUntil(
		(async () => {
			const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
			const page = pages.find((p) => p.visibilityState === 'visible') ?? pages[0];
			if (!page) return self.clients.openWindow(url);
			// The page goes there itself (lib/push/usePush.ts), without loading again.
			page.postMessage({ type: 'open', url });
			return page.focus();
		})()
	);
});
