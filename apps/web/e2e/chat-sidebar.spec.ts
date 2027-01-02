import type { Page } from '@playwright/test';
import { mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

const now = () => Math.floor(Date.now() / 1000);
const chats = () => [
	savedChat(
		'c1',
		'Trip planning',
		[
			{ id: 'u', role: 'user', content: 'Plan a trip' },
			{ id: 'a', role: 'assistant', content: 'Sure', model: 'qwen', done: true }
		],
		{ updated_at: now(), last_read_at: now() - 100 }
	),
	savedChat('c2', 'Recipe ideas', [{ id: 'u', role: 'user', content: 'Soup?' }], {
		updated_at: now() - 86400,
		last_read_at: now()
	}),
	savedChat('c3', 'Pinned notes', [], { pinned: true, updated_at: now() - 50, last_read_at: now() }),
	savedChat('c4', 'Work stuff', [], { folder_id: 'f1', updated_at: now() - 60, last_read_at: now() })
];
const folders = [
	{ id: 'f1', name: 'Work', parent_id: null },
	{ id: 'f2', name: 'Sub', parent_id: 'f1' }
];

async function open(page: Page, user: { role?: 'admin' | 'user' } = {}) {
	await page.context().addInitScript(() => window.localStorage.setItem('sidebar', 'true'));
	const chat = await mockChat(page, { chats: chats(), folders, user });
	await page.goto('/');
	return chat;
}
const ADMIN = {
	role: 'admin' as const,
	features: { enable_notes: true, enable_calendar: true, enable_automations: true, enable_benchmarks: true }
};
const item = (page: Page, title: string) => page.getByTestId('chat-item').filter({ hasText: title });

test('lists pinned chats, folders and recent chats, with unread marks', async ({ page }) => {
	await open(page);
	const list = page.getByRole('region', { name: 'Recents' });
	await expect(list.getByRole('link', { name: /Trip planning/ })).toBeVisible();
	await expect(list.getByRole('link', { name: /Recipe ideas/ })).toBeVisible();
	await expect(item(page, 'Trip planning').getByLabel('Unread')).toBeVisible();
	await expect(item(page, 'Recipe ideas').getByLabel('Unread')).toHaveCount(0);
	await expect(page.getByText('Pinned', { exact: true })).toBeVisible();
	await expect(item(page, 'Pinned notes')).toBeVisible();
	const tree = page.getByRole('list', { name: 'Folders' });
	await expect(tree.getByRole('link', { name: 'Work' })).toBeVisible();
	await expect(tree.getByRole('link', { name: 'Sub' })).toHaveCount(0);
	await tree.getByRole('button', { name: 'Expand Work' }).click();
	await expect(tree.getByRole('link', { name: 'Sub' })).toBeVisible();
	await expect(item(page, 'Work stuff')).toBeVisible();
});

test('opening a chat clears its unread mark and tells the server', async ({ page }) => {
	const chat = await open(page);
	await chat.socket.connected;
	await item(page, 'Trip planning').getByRole('link').click();
	await expect(page).toHaveURL(/\/c\/c1$/);
	await expect(page.getByTestId('response-message')).toContainText('Sure');
	await expect(item(page, 'Trip planning').getByLabel('Unread')).toHaveCount(0);
	await expect
		.poll(() => chat.socket.emitted('events:chat').some((d) => d.chat_id === 'c1' && d.data.type === 'last_read_at'))
		.toBe(true);
});

test('rename in place, pin, clone and delete from the menu', async ({ page }) => {
	const chat = await open(page);
	await item(page, 'Recipe ideas').getByRole('link').dblclick();
	const input = page.getByRole('textbox', { name: 'Chat title' });
	await input.fill('Soup recipes');
	await input.press('Enter');
	await expect(item(page, 'Soup recipes')).toBeVisible();
	await expect.poll(() => chat.seen.updates.some((u) => u.id === 'c2' && u.chat.title === 'Soup recipes')).toBe(true);

	await item(page, 'Soup recipes').hover();
	await page.getByRole('button', { name: 'Chat menu: Soup recipes' }).click();
	await page.getByRole('menuitem', { name: 'Pin' }).click();
	await expect.poll(() => chat.seen.actions).toContain('pin:c2');

	await item(page, 'Trip planning').hover();
	await page.getByRole('button', { name: 'Chat menu: Trip planning' }).click();
	await page.getByRole('menuitem', { name: 'Clone' }).click();
	await expect(page).toHaveURL(/\/c\/c1-clone$/);
	await expect(item(page, 'Clone of Trip planning')).toBeVisible();

	await item(page, 'Clone of Trip planning').hover();
	await page.getByRole('button', { name: 'Chat menu: Clone of Trip planning' }).click();
	await page.getByRole('menuitem', { name: 'Delete' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
	await expect(page).toHaveURL(/localhost:5174\/$/);
	await expect(item(page, 'Clone of Trip planning')).toHaveCount(0);
});

test('share asks who can open the link, then copies it, and move puts a chat in a folder', async ({ page }) => {
	// An admin may make a link anyone can open, whatever the sharing permissions say.
	const chat = await open(page, { role: 'admin' });
	await page.route('**/api/v1/users/search*', (route) => route.fulfill({ json: { users: [], total: 1 } }));
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	await item(page, 'Trip planning').hover();
	await page.getByRole('button', { name: 'Chat menu: Trip planning' }).click();
	await page.getByRole('menuitem', { name: 'Share' }).click();
	// Nothing is chosen or created until the owner answers (#1006, S2-D2).
	const dialog = page.getByRole('dialog', { name: 'Share chat' });
	const create = dialog.getByRole('button', { name: 'Create and copy link' });
	await expect(create).toBeDisabled();
	expect(chat.seen.actions).not.toContain('share:c1');
	await dialog.getByRole('radio', { name: 'Anyone with the link' }).click();
	await create.click();
	await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/s\/share-c1$/);
	expect(chat.seen.actions).toContain('access:c1');
	await expect(dialog.getByRole('textbox', { name: 'Link' })).toHaveValue(/\/s\/share-c1$/);
	await expect(dialog.getByRole('radio', { name: 'Anyone with the link' })).toHaveAttribute('aria-checked', 'true');
	// Users and groups stay hidden while one account exists (WRD-4).
	await expect(dialog.getByText('Access List')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);

	await item(page, 'Recipe ideas').hover();
	await page.getByRole('button', { name: 'Chat menu: Recipe ideas' }).click();
	await page.getByRole('menuitem', { name: 'Move' }).click();
	await page.getByRole('menuitem', { name: 'Work' }).click();
	await expect.poll(() => chat.seen.actions).toContain('folder:c2');
	await expect(page.getByRole('region', { name: 'Recents' }).getByText('Recipe ideas')).toHaveCount(0);
});

test('archiving the open chat goes home', async ({ page }) => {
	const chat = await open(page);
	await item(page, 'Trip planning').getByRole('link').click();
	await expect(page).toHaveURL(/\/c\/c1$/);
	await item(page, 'Trip planning').hover();
	await page.getByRole('button', { name: 'Chat menu: Trip planning' }).click();
	await page.getByRole('menuitem', { name: 'Archive' }).click();
	await expect(page).toHaveURL(/localhost:5174\/$/);
	expect(chat.seen.actions).toContain('archive:c1');
});

test('search finds chats with Ctrl+K and opens one', async ({ page }) => {
	const chat = await open(page);
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
	await page.keyboard.press('Control+k');
	const results = page.getByRole('listbox', { name: 'Search results' });
	// Before anything is typed the list offers recent chats (#952).
	await expect(results.getByRole('group', { name: 'Recent chats' })).toBeVisible();
	await page.getByRole('combobox', { name: 'Search chats' }).fill('recipe');
	// The recent chats give way to the results, the first highlighted: Enter opens it (NAV-5).
	await expect(results.getByRole('group', { name: 'Recent chats' })).toHaveCount(0);
	await expect(results.getByRole('option', { name: /Recipe ideas/ })).toHaveAttribute('aria-selected', 'true');
	expect(chat.seen.searches).toContain('recipe');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/c\/c2$/);
});

test('folders: create, edit with a system prompt, and delete', async ({ page }) => {
	const chat = await open(page);
	await page.getByRole('button', { name: 'New Folder' }).click();
	await page.getByLabel('Name', { exact: true }).fill('Travel');
	await page.getByRole('button', { name: 'Create folder' }).click();
	await expect(page.getByRole('list', { name: 'Folders' }).getByRole('link', { name: 'Travel' })).toBeVisible();
	expect(chat.seen.folderCalls).toContain('POST /');

	await page.getByRole('list', { name: 'Folders' }).getByRole('link', { name: 'Work' }).hover();
	await page.getByRole('button', { name: 'Folder menu: Work' }).click();
	await page.getByRole('menuitem', { name: 'Edit' }).click();
	await page.getByLabel('Instructions for chats in this folder (optional)').fill('Be formal');
	await page.getByRole('button', { name: 'Save folder' }).click();
	await expect.poll(() => chat.seen.folderCalls).toContain('POST /f1/update');

	await page.getByRole('list', { name: 'Folders' }).getByRole('link', { name: 'Travel' }).hover();
	await page.getByRole('button', { name: 'Folder menu: Travel' }).click();
	await page.getByRole('menuitem', { name: 'Delete' }).click();
	await page.getByRole('dialog', { name: 'Delete folder?' }).getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByRole('list', { name: 'Folders' }).getByRole('link', { name: 'Travel' })).toHaveCount(0);
});

test.describe('on a touch phone', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	test('the drawer names every row whole, and its rows scroll with the chats (TYP-7, LAY-7)', async ({ page }) => {
		await mockChat(page, { chats: chats(), folders, user: ADMIN });
		await page.goto('/');
		await page.getByRole('button', { name: 'Open navigation menu' }).click();
		const drawer = page.getByRole('dialog', { name: 'Navigation' });
		const rows = drawer.getByRole('list', { name: 'Pages' }).getByRole('listitem');
		await expect(rows).toHaveText([
			'New chat',
			'Search',
			'Workspace',
			'Notes',
			'Automations',
			'Benchmarks',
			'Server',
			'More'
		]);
		for (const row of await rows.all()) {
			expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
			// Every box in the row, since a name is cut off inside its own.
			expect(
				await row.evaluate((el) =>
					[el, ...el.querySelectorAll('*')].every((e) => e.scrollWidth <= e.clientWidth || !e.clientWidth)
				)
			).toBe(true);
		}
		// The last chat is reached by scrolling the drawer, with the user row still in place.
		const last = drawer.getByRole('link', { name: 'Recipe ideas' });
		await last.scrollIntoViewIfNeeded();
		await expect(last).toBeInViewport();
		await expect(drawer.getByRole('navigation', { name: 'Main' }).getByRole('button').last()).toBeInViewport();
		// More opens inside the screen, and an item closes the drawer.
		await drawer.getByRole('button', { name: 'More', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Calendar' }).click();
		await expect(page).toHaveURL(/\/calendar/);
		await expect(drawer).toHaveCount(0);
	});
});

test('a row is hidden, moved and dragged in Customize sidebar, and saved with the account', async ({ page }) => {
	await page.context().addInitScript(() => window.localStorage.setItem('sidebar', 'true'));
	await mockChat(page, { chats: chats(), folders, user: ADMIN });
	let ui: Record<string, unknown> = { theme: 'dark' };
	await page.route('**/api/v1/users/user/settings**', (route) => {
		if (route.request().method() !== 'GET') ui = route.request().postDataJSON().ui;
		return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ui }) });
	});
	await page.goto('/');
	const rows = page.getByRole('list', { name: 'Pages' }).getByRole('listitem');
	await expect(rows).toHaveText([
		'New chat',
		'Search',
		'Workspace',
		'Notes',
		'Automations',
		'Benchmarks',
		'Server',
		'More'
	]);

	const more = page.getByRole('button', { name: 'More', exact: true });
	await more.click();
	await page.getByRole('menuitem', { name: 'Customize sidebar' }).click();
	const dialog = page.getByRole('dialog', { name: 'Customize sidebar' });
	await dialog.getByRole('switch', { name: 'Show Notes in the sidebar' }).click();
	// From the keyboard: focus stays with the row while it moves.
	await dialog.getByRole('button', { name: 'Move Benchmarks up' }).focus();
	for (let i = 0; i < 4; i++) await page.keyboard.press('Enter');
	// At the top its Up is disabled, so focus is on its Down.
	await expect(dialog.getByRole('list', { name: 'Sidebar rows' }).getByRole('listitem').first()).toHaveText(
		'Benchmarks'
	);
	await expect(dialog.getByRole('button', { name: 'Move Benchmarks down' })).toBeFocused();
	// By dragging, in steps, as a hand does.
	const middle = async (name: string) => {
		const box = await dialog.getByRole('listitem').filter({ hasText: name }).boundingBox();
		if (!box) throw new Error(`${name} has no box`);
		return { x: box.x + 90, y: box.y + box.height / 2 };
	};
	const [from, to] = [await middle('Search'), await middle('Workspace')];
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 15 });
	await page.mouse.up();
	const order = ['Benchmarks', 'Workspace', 'Search'];
	await expect(dialog.getByRole('listitem').first()).toHaveText('Benchmarks');
	await dialog.getByRole('button', { name: 'Done' }).click();
	await expect(more).toBeFocused();
	await expect(rows).toHaveText(['New chat', ...order, 'Automations', 'Server', 'More']);
	// Saved whole, beside the settings it does not touch, and there after a reload and on the rail.
	await expect
		.poll(() => (ui.sidebarRows as { id: string }[] | undefined)?.map((c) => c.id).slice(0, 3))
		.toEqual(order.map((name) => name.toLowerCase()));
	expect(ui.theme).toBe('dark');
	await page.reload();
	await expect(rows).toHaveText(['New chat', ...order, 'Automations', 'Server', 'More']);
	await page.getByRole('button', { name: 'Close sidebar' }).click();
	const rail = page.getByRole('complementary', { name: 'Sidebar' });
	await expect(rail.getByRole('link', { name: 'Benchmarks' })).toBeVisible();
	await expect(rail.getByRole('link', { name: 'Notes' })).toHaveCount(0);
});
