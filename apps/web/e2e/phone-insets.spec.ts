import type { Locator, Page } from '@playwright/test';
import { mockChat } from './chat-helpers';
import { expect, test } from './test';

// LAY-8 on an iPhone's screen: Chromium draws no notch, home indicator or
// keyboard, so the browser is told the first two (what env(safe-area-inset-*)
// reads) and the keyboard's height is set where keyboardInset.ts keeps it.
// How iOS itself behaves is checked by hand (docs/plans/mobile-app.md).
const SCREEN = { width: 390, height: 844 };
const NOTCH = 47;
const INDICATOR = 34;
const KEYBOARD = 336;

async function iphone(page: Page) {
	await page.setViewportSize(SCREEN);
	const devtools = await page.context().newCDPSession(page);
	await devtools.send('Emulation.setSafeAreaInsetsOverride', {
		insets: { top: NOTCH, bottom: INDICATOR, left: 0, right: 0 }
	});
}

const edges = async (locator: Locator) => {
	const box = await locator.boundingBox();
	if (!box) throw new Error('not on screen');
	return { top: box.y, bottom: box.y + box.height };
};

test('the chat keeps clear of the notch, the home indicator and the keyboard', async ({ page }) => {
	await iphone(page);
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	const menu = page.getByRole('button', { name: 'Open navigation menu' });
	const box = page.locator('[data-composite-field]').first();
	await expect(box).toBeVisible();

	expect((await edges(menu)).top).toBeGreaterThanOrEqual(NOTCH);
	expect((await edges(box)).bottom).toBeLessThanOrEqual(SCREEN.height - INDICATOR);

	await page.evaluate((px) => document.documentElement.style.setProperty('--keyboard-inset', `${px}px`), KEYBOARD);
	await expect.poll(async () => (await edges(box)).bottom).toBeLessThanOrEqual(SCREEN.height - KEYBOARD);
	expect((await edges(menu)).top).toBeGreaterThanOrEqual(NOTCH);
	// The page itself did not grow past the screen.
	expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(SCREEN.height);
});

test('the drawer and a full-height dialog keep clear of them too', async ({ page }) => {
	await iphone(page);
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;

	await page.getByRole('button', { name: 'Open navigation menu' }).click();
	const drawer = page.getByRole('dialog', { name: 'Navigation' });
	await expect(drawer).toBeVisible();
	// The surface reaches both edges; what is in it does not.
	await expect.poll(() => edges(drawer)).toEqual({ top: 0, bottom: SCREEN.height });
	const buttons = drawer.locator('a:visible, button:visible');
	expect((await edges(buttons.first())).top).toBeGreaterThanOrEqual(NOTCH);
	expect((await edges(buttons.last())).bottom).toBeLessThanOrEqual(SCREEN.height - INDICATOR);
	await page.keyboard.press('Escape');

	await page.goto('/?settings=general');
	const settings = page.getByRole('dialog', { name: 'Settings' });
	await expect(settings).toBeVisible();
	await expect.poll(async () => (await edges(settings)).top).toBeGreaterThanOrEqual(NOTCH);
	expect((await edges(settings)).bottom).toBeLessThanOrEqual(SCREEN.height - INDICATOR);

	// Typing in it: it is centred, and as tall as fits, between the notch and the keyboard.
	await page.evaluate((px) => document.documentElement.style.setProperty('--keyboard-inset', `${px}px`), KEYBOARD);
	await expect.poll(async () => (await edges(settings)).bottom).toBeLessThanOrEqual(SCREEN.height - KEYBOARD);
	expect((await edges(settings)).top).toBeGreaterThanOrEqual(NOTCH);
});

test('on its side, a dialog keeps clear of the notch at the left', async ({ page }) => {
	await iphone(page);
	await page.setViewportSize({ width: SCREEN.height, height: SCREEN.width });
	const devtools = await page.context().newCDPSession(page);
	await devtools.send('Emulation.setSafeAreaInsetsOverride', {
		insets: { top: 0, bottom: 21, left: NOTCH, right: NOTCH }
	});
	const chat = await mockChat(page);
	await page.goto('/?settings=general');
	await chat.socket.connected;
	const settings = page.getByRole('dialog', { name: 'Settings' });
	await expect(settings).toBeVisible();
	await expect.poll(async () => (await settings.boundingBox())?.x).toBeGreaterThanOrEqual(NOTCH);
	const box = await settings.boundingBox();
	expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(SCREEN.height - NOTCH);
});

test('the page names its manifest, and the viewport reaches behind the notch', async ({ page }) => {
	await page.goto('/auth');
	await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.json');
	await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
});
