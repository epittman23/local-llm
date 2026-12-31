import { mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

// The chat's side panel (canvas Phase 1, CNV-2, LAY-4, NAV-4): a resizable
// column where the space beside the sidebar holds it and 24 rem of chat, else
// a full-screen sheet over the chat.

const convo = () => [
	savedChat('c1', 'Arithmetic', [
		{ id: 'u1', role: 'user', content: 'What is 2+2?' },
		{ id: 'a1', role: 'assistant', content: 'It is 4', model: 'qwen', modelName: 'Qwen', done: true }
	])
];

/** The chat sidebar's one button, which holds Controls on a tab (docs/plans/chat-sidebar.md). */
const sidebar = (page: import('@playwright/test').Page) => page.getByRole('button', { name: 'Activity', exact: true });

test('at 390 px the chat sidebar is a full-screen sheet over the chat, and closes back to it (#901)', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	const menu = await openActivity(page);

	const sheet = page.getByRole('dialog', { name: 'Activity' });
	await expect(sheet.getByRole('heading', { name: 'Activity' })).toBeFocused();
	// It covers the whole screen, with its own surface, so nothing of the chat shows through.
	// (Polled: it slides in.)
	await expect.poll(async () => await sheet.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
	expect(await sheet.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toMatch(/rgba\(.*, 0\)|transparent/);
	await expect(page.getByRole('complementary', { name: 'Activity' })).toHaveCount(0);
	await expect(sheet.getByRole('button', { name: /close/i })).toHaveCount(1);
	await expect(sheet.getByRole('separator')).toHaveCount(0);
	await expect(sheet.getByRole('button', { name: /^Controls/ })).toBeVisible();
	// The page never scrolls sideways (LAY-4).
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

	await sheet.getByRole('button', { name: 'Close activity' }).click();
	await expect(sheet).toHaveCount(0);
	await expect(menu).toBeFocused();

	// Escape closes it too, back to the same place.
	await openActivity(page);
	await expect(page.getByRole('dialog', { name: 'Activity' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Activity' })).toHaveCount(0);
	await expect(menu).toBeFocused();
});

test('at 1440 px the chat sidebar is a column beside the chat; the arrows resize it and a reload keeps the width', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	await sidebar(page).click();

	const panel = page.getByRole('complementary', { name: 'Activity' });
	await expect(panel.getByRole('heading', { name: 'Activity' })).toBeFocused();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	expect((await panel.boundingBox())?.width).toBe(384);
	// The chat stays usable beside it.
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();

	const handle = panel.getByRole('separator', { name: 'Resize activity' });
	await handle.focus();
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('Shift+ArrowLeft');
	await expect(handle).toHaveAttribute('aria-valuenow', '464');
	expect((await panel.boundingBox())?.width).toBe(464);
	await page.keyboard.press('ArrowRight');
	await expect(handle).toHaveAttribute('aria-valuenow', '448');

	await page.reload();
	await sidebar(page).click();
	await expect(page.getByRole('separator', { name: 'Resize activity' })).toHaveAttribute('aria-valuenow', '448');

	// Escape from inside closes it and focus returns to its button; Escape in the message box does not.
	await page.getByRole('textbox', { name: 'Message' }).focus();
	await page.keyboard.press('Escape');
	await expect(panel).toBeVisible();
	await panel.getByRole('button', { name: /^Controls/ }).click();
	await panel.getByLabel('System prompt').focus();
	await page.keyboard.press('Escape');
	await expect(panel).toHaveCount(0);
	await expect(sidebar(page)).toBeFocused();
});

test('the column resizes by dragging its handle', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	await sidebar(page).click();
	const handle = page.getByRole('separator', { name: 'Resize activity' });
	const box = await handle.boundingBox();
	if (!box) throw new Error('The resize handle has no box');
	await page.mouse.move(box.x + box.width / 2, box.y + 200);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2 - 100, box.y + 200, { steps: 5 });
	await page.mouse.up();
	await expect(handle).toHaveAttribute('aria-valuenow', '484');
});

test('at 768 px with the sidebar open there is no room for a column: a sheet', async ({ page }) => {
	await page.setViewportSize({ width: 768, height: 900 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	await expect(page.getByRole('complementary', { name: 'Sidebar' })).toHaveAttribute('class', /w-64/);
	await sidebar(page).click();
	await expect(page.getByRole('dialog', { name: 'Activity' })).toBeVisible();
	await expect(page.getByRole('complementary', { name: 'Activity' })).toHaveCount(0);
});

test('at 1024 px with the sidebar open the chat sidebar is a column', async ({ page }) => {
	await page.setViewportSize({ width: 1024, height: 768 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	await sidebar(page).click();
	await expect(page.getByRole('complementary', { name: 'Activity' })).toBeVisible();
	await expect(page.getByRole('dialog')).toHaveCount(0);
});

/** On a phone a saved chat's Activity is in its menu. */
async function openActivity(page: import('@playwright/test').Page) {
	const menu = page.getByRole('button', { name: 'Chat menu', exact: true });
	await menu.click();
	await page.getByRole('menuitem', { name: 'Activity' }).click();
	return menu;
}

test('at 390 px the chat has one header row, the app bar, holding its title over its model, and its menu (#1091)', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	const bar = page.getByRole('banner');
	const heading = bar.getByRole('button', { name: /^Model:.*Arithmetic$/ });
	await expect(heading.getByText('Arithmetic')).toBeVisible();
	await expect(bar.getByRole('button', { name: 'Chat menu', exact: true })).toBeVisible();
	await expect(page.locator('header[data-page-top]')).toHaveCount(0);
	// Tapping the name opens the model list below it.
	await heading.click();
	await expect(page.getByRole('option').first()).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(heading).toBeFocused();
	// New chat is the menu's first item.
	await bar.getByRole('button', { name: 'Chat menu', exact: true }).click();
	await expect(page.getByRole('menuitem').first()).toHaveText('New chat');
	await page.keyboard.press('Escape');
	// Nothing in the bar is pushed off the screen.
	const box = await bar.boundingBox();
	expect(box?.width).toBe(390);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test.describe('the message box on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	test('is one row that grows with the text and shrinks after sending (LAY-9)', async ({ page }) => {
		const chat = await mockChat(page, { chats: convo() });
		await page.goto('/c/c1');
		await chat.socket.connected;
		const pill = page.locator('[data-composite-field]').first();
		const height = async () => (await pill.boundingBox())?.height ?? 0;
		expect(await height()).toBeLessThanOrEqual(56);
		const box = page.getByRole('textbox', { name: 'Message' });
		await box.fill('one\ntwo\nthree');
		expect(await height()).toBeGreaterThan(80);
		// The buttons stay at the bottom, 44 px each.
		const send = await page.getByRole('button', { name: 'Send message' }).boundingBox();
		const add = await page.getByRole('button', { name: /^Add to message/ }).boundingBox();
		const field = await pill.boundingBox();
		for (const b of [send, add]) {
			expect(b?.width ?? 0).toBeGreaterThanOrEqual(44);
			expect(field && b && field.y + field.height - (b.y + b.height)).toBeLessThanOrEqual(6);
		}
		await page.getByRole('button', { name: 'Send message' }).click();
		await expect.poll(height).toBeLessThanOrEqual(56);
		await page.getByRole('button', { name: 'Stop', exact: true }).tap();
		await expect.poll(() => chat.seen.stops.length).toBe(1);
	});

	test('an open attach dialog and its text stay when the phone is turned on its side', async ({ page }) => {
		const chat = await mockChat(page, { chats: convo() });
		await page.goto('/c/c1');
		await chat.socket.connected;
		await page.getByRole('button', { name: /^Add to message/ }).tap();
		await page.getByRole('button', { name: 'Web page' }).tap();
		const field = page.getByRole('dialog').getByRole('textbox');
		await field.fill('https://example.com/a');
		await page.setViewportSize({ width: 844, height: 390 });
		await expect(page.getByRole('button', { name: 'Model: Qwen', exact: true, includeHidden: true })).toBeAttached();
		await expect(field).toHaveValue('https://example.com/a');
	});

	test('New chat is in the menu of a temporary chat, which has no saved chat behind it', async ({ page }) => {
		const chat = await mockChat(page);
		await page.goto('/');
		await chat.socket.connected;
		await page.getByRole('button', { name: 'Chat menu', exact: true }).tap();
		await expect(page.getByRole('menuitem')).toHaveText(['New chat', 'Activity']);
	});
});

test('on a short phone the bar folds and the chat’s buttons float at the top right, still reachable (A11Y-5)', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 500 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	await expect(page.getByRole('button', { name: 'Chat menu', exact: true })).toBeVisible();
	const slot = page.getByTestId('shell-bar-slot');
	expect(await slot.evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
	const box = await slot.boundingBox();
	expect(box && box.x + box.width).toBeGreaterThan(370);
	expect(box?.y).toBe(8);
	const menu = await openActivity(page);
	await expect(page.getByRole('dialog', { name: 'Activity' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu).toBeFocused();
});

test('on a short phone a page without messages starts below the floating buttons (A11Y-5)', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 500 });
	await mockChat(page, { folders: [{ id: 'f1', name: 'Statistics', data: {} }] });
	await page.goto('/folders/f1');
	const heading = page.getByRole('heading', { level: 1, name: 'Statistics' });
	await expect(heading).toBeVisible();
	const slot = await page.getByTestId('shell-bar-slot').boundingBox();
	const menu = await page.getByRole('button', { name: 'Open navigation menu' }).boundingBox();
	const top = (await heading.boundingBox())?.y ?? 0;
	expect(slot && menu && top >= Math.max(slot.y + slot.height, menu.y + menu.height)).toBe(true);
});

test('the meter moves Activity to Context, from the summary or from Controls, and a long summary scrolls inside it', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 480 });
	const context = { used: 20_000, window: 65_536, threshold: 52_000, breakdown: { messages: 20_000 }, measured: true };
	const tasks = Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, content: `Step ${i + 1}`, status: 'pending' }));
	const messages = [
		{ id: 'u1', role: 'user', content: 'What is 2+2?' },
		{ id: 'a1', role: 'assistant', content: 'It is 4', model: 'qwen', done: true, context }
	];
	const chat = await mockChat(page, { chats: [savedChat('c1', 'Arithmetic', messages, { tasks })] });
	await page.goto('/c/c1');
	await chat.socket.connected;
	await sidebar(page).click();
	const panel = page.getByRole('complementary', { name: 'Activity' });
	const section = panel.getByRole('region', { name: 'Context' });
	await expect(panel.getByRole('region', { name: 'Plan' })).toBeInViewport();
	await expect(section).not.toBeInViewport();
	const meter = page.getByTestId('context-meter');
	await meter.click();
	await expect(section).toBeInViewport();
	// Scrolled away, asking again moves there again.
	await panel.getByTestId('activity-summary').evaluate((el) => el.scrollTo(0, 0));
	await expect(section).not.toBeInViewport();
	await meter.click();
	await expect(section).toBeInViewport();

	await panel.getByRole('button', { name: /^Controls/ }).click();
	await expect(panel.getByRole('heading', { name: 'Controls', level: 2 })).toBeFocused();
	await meter.click();
	await expect(section).toBeInViewport();
	await expect(panel.getByRole('heading', { name: 'Activity', level: 2 })).toBeVisible();
	expect(await page.evaluate(() => document.scrollingElement?.scrollTop)).toBe(0);
});
