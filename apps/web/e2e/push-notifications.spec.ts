import type { Page, Worker } from '@playwright/test';
import { mockChat } from './chat-helpers';
import { expect, test } from './test';

// public/sw.js in a real browser. The push itself comes from a push service
// no test reaches, so its message is handed to the worker as an event.

async function worker(page: Page): Promise<Worker> {
	const started = page.context().waitForEvent('serviceworker');
	await page.evaluate(async () => {
		await navigator.serviceWorker.register('/sw.js');
		await navigator.serviceWorker.ready;
	});
	return started;
}

/** Delivers `data` as a push and returns what was shown. */
const push = (sw: Worker, data: string | null) =>
	sw.evaluate(async (data) => {
		const scope = globalThis as unknown as {
			registration: { showNotification: (title: string, options: object) => Promise<void> };
			dispatchEvent: (event: Event) => boolean;
			PushEvent: new (type: string, init: object) => Event;
		};
		const shown: { title: string; options: { body?: string; tag?: string; data?: { url: string } } }[] = [];
		// Headless Chromium grants no notifications.
		scope.registration.showNotification = async (title, options) => {
			shown.push({ title, options });
		};
		scope.dispatchEvent(new scope.PushEvent('push', data === null ? {} : { data }));
		return shown;
	}, data);

test('the service worker shows each push and keeps links inside the app', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	const sw = await worker(page);
	const origin = new URL(page.url()).origin;

	const message = { title: 'local-llm', body: 'Your reply is ready', url: '/c/abc', tag: 'chat:abc' };
	expect(await push(sw, JSON.stringify(message))).toEqual([
		{
			title: 'local-llm',
			options: {
				body: 'Your reply is ready',
				tag: 'chat:abc',
				renotify: true,
				icon: '/icon-512.png',
				data: { url: `${origin}/c/abc` }
			}
		}
	]);
	// iOS withdraws permission from an app that receives a push and shows nothing.
	for (const unreadable of [null, 'not json', '{}']) expect(await push(sw, unreadable)).toHaveLength(1);
	const [away] = await push(sw, JSON.stringify({ ...message, url: 'https://example.com/x' }));
	expect(away.options.data?.url).toBe(`${origin}/`);
});

test('tapping a notification opens its chat in the page that is already there', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	const sw = await worker(page);
	await page.evaluate(() => {
		(window as unknown as { kept: boolean }).kept = true;
	});

	await sw.evaluate(async () => {
		const scope = globalThis as unknown as {
			dispatchEvent: (event: Event) => boolean;
			location: Location;
		};
		const event = Object.assign(new Event('notificationclick'), {
			notification: { close: () => {}, data: { url: `${scope.location.origin}/c/abc` } },
			waitUntil: (work: Promise<unknown>) => void work.catch(() => {})
		});
		scope.dispatchEvent(event);
	});

	await expect(page).toHaveURL(/\/c\/abc$/);
	// The page went there itself; it was not loaded again.
	expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});
