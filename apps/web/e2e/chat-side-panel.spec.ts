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
const sidebar = (page: import('@playwright/test').Page) =>
	page.getByRole('button', { name: 'Chat sidebar', exact: true });

test('at 390 px the chat sidebar is a full-screen sheet over the chat, and closes back to it (#901)', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	await sidebar(page).click();

	const sheet = page.getByRole('dialog', { name: 'Chat sidebar' });
	await expect(sheet.getByRole('heading', { name: 'Chat sidebar' })).toBeFocused();
	// It covers the whole screen, with its own surface, so nothing of the chat shows through.
	// (Polled: it slides in.)
	await expect.poll(async () => await sheet.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
	expect(await sheet.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toMatch(/rgba\(.*, 0\)|transparent/);
	await expect(page.getByRole('complementary', { name: 'Chat sidebar' })).toHaveCount(0);
	await expect(sheet.getByRole('button', { name: /close/i })).toHaveCount(1);
	await expect(sheet.getByRole('separator')).toHaveCount(0);
	// Its five tabs fit or scroll in their own row; the page never scrolls sideways (LAY-4).
	await expect(sheet.getByRole('tab')).toHaveCount(5);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

	await sheet.getByRole('button', { name: 'Close chat sidebar' }).click();
	await expect(sheet).toHaveCount(0);
	await expect(sidebar(page)).toBeFocused();

	// Escape closes it too, back to the same place.
	await sidebar(page).click();
	await expect(page.getByRole('dialog', { name: 'Chat sidebar' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Chat sidebar' })).toHaveCount(0);
	await expect(sidebar(page)).toBeFocused();
});

test('at 1440 px the chat sidebar is a column beside the chat; the arrows resize it and a reload keeps the width', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	await sidebar(page).click();

	const panel = page.getByRole('complementary', { name: 'Chat sidebar' });
	await expect(panel.getByRole('heading', { name: 'Chat sidebar' })).toBeFocused();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	expect((await panel.boundingBox())?.width).toBe(384);
	// The chat stays usable beside it.
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();

	const handle = panel.getByRole('separator', { name: 'Resize chat sidebar' });
	await handle.focus();
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('Shift+ArrowLeft');
	await expect(handle).toHaveAttribute('aria-valuenow', '464');
	expect((await panel.boundingBox())?.width).toBe(464);
	await page.keyboard.press('ArrowRight');
	await expect(handle).toHaveAttribute('aria-valuenow', '448');

	await page.reload();
	await sidebar(page).click();
	await expect(page.getByRole('separator', { name: 'Resize chat sidebar' })).toHaveAttribute('aria-valuenow', '448');

	// Escape from inside closes it and focus returns to its button; Escape in the message box does not.
	await page.getByRole('textbox', { name: 'Message' }).focus();
	await page.keyboard.press('Escape');
	await expect(panel).toBeVisible();
	await panel.getByRole('tab', { name: 'Controls' }).click();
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
	const handle = page.getByRole('separator', { name: 'Resize chat sidebar' });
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
	await expect(page.getByRole('dialog', { name: 'Chat sidebar' })).toBeVisible();
	await expect(page.getByRole('complementary', { name: 'Chat sidebar' })).toHaveCount(0);
});

test('at 1024 px with the sidebar open the chat sidebar is a column', async ({ page }) => {
	await page.setViewportSize({ width: 1024, height: 768 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	await sidebar(page).click();
	await expect(page.getByRole('complementary', { name: 'Chat sidebar' })).toBeVisible();
	await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('at 390 px the chat has one header row, the app bar, holding its title, sidebar button and menu (#1091)', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	const bar = page.getByRole('banner');
	await expect(bar.getByText('Arithmetic')).toBeVisible();
	await expect(bar.getByRole('button', { name: 'Chat sidebar', exact: true })).toBeVisible();
	await expect(bar.getByRole('button', { name: 'Chat menu', exact: true })).toBeVisible();
	await expect(page.locator('header[data-page-top]')).toHaveCount(0);
	// The model picker moved to the composer.
	const compact = page.getByRole('button', { name: /^Model:/ });
	await expect(compact).toBeVisible();
	const message = await page.getByRole('textbox', { name: 'Message' }).boundingBox();
	const picker = await compact.boundingBox();
	expect(picker && message && picker.y > message.y).toBe(true);
	// Nothing in the bar is pushed off the screen.
	const box = await bar.boundingBox();
	expect(box?.width).toBe(390);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('on a short phone the bar folds and the chat’s buttons float at the top right, still reachable (A11Y-5)', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 500 });
	await mockChat(page, { chats: convo() });
	await page.goto('/c/c1');
	const controls = sidebar(page);
	await expect(controls).toBeVisible();
	const slot = page.getByTestId('shell-bar-slot');
	expect(await slot.evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
	const box = await slot.boundingBox();
	expect(box && box.x + box.width).toBeGreaterThan(370);
	expect(box?.y).toBe(8);
	await controls.click();
	await expect(page.getByRole('dialog', { name: 'Chat sidebar' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(controls).toBeFocused();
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
