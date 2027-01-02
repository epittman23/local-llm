import type { Page } from '@playwright/test';
import { json, mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

// The phone rules that can be measured (docs/guides/ui-standard.md): nothing scrolls the
// page sideways (LAY-4), everything tapped is 44 by 44 px (LAY-3), and no field is under
// 16 px, which makes iOS zoom (TYP-4). Each page is measured as it opens, on empty data;
// a page's own spec covers what it looks like when full.
const PHONE = { width: 390, height: 693 };
test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

const under = (base: string, names: string) => names.split(' ').map((name) => base + name);

// Benchmarks is being rebuilt page by page and is measured there once it is (#1265).
const routes = [
	...under('/', ' c/c1 home nope notes calendar automations channels playground server'),
	...under(
		'/workspace/',
		'models models/create knowledge knowledge/create prompts prompts/create skills skills/create tools tools/create'
	),
	...under('/admin/', 'users/overview users/groups evaluations/leaderboard functions analytics'),
	...under('/?settings=', 'general interface notifications shortcuts connections tools personalization'),
	...under('/?settings=', 'audio data_controls archived_chats account about'),
	...under('/admin/settings/', 'general authentication connections models subagents interface audio'),
	...under('/admin/settings/', 'images evaluations integrations documents web code-execution db')
];

/** What on the page breaks a rule, in words, so that a failure names it. */
const breaches = (page: Page) =>
	page.evaluate(() => {
		const found: string[] = [];
		const sideways = document.documentElement.scrollWidth - window.innerWidth;
		if (sideways > 0) found.push(`the page scrolls sideways by ${sideways}px`);
		const controls =
			'button, a[href], input, select, textarea, [role=button], [role=tab], [role=switch], [role=checkbox], [role=combobox], [role=radio], [role=option], [role^=menuitem]';
		for (const el of document.querySelectorAll<HTMLElement>(controls)) {
			const style = getComputedStyle(el);
			let { width, height } = el.getBoundingClientRect();
			if (width <= 1 || height <= 1 || style.visibility === 'hidden') continue;
			// A link inside a sentence is as tall as its line (WCAG 2.5.8 leaves it out too).
			if (el.matches('p a')) continue;
			// Drawn only once Tab reaches it (A11Y-3).
			if (el.matches('a[href="#content"]')) continue;
			// The form field Radix hides behind a switch or a checkbox.
			if (el.matches('input[aria-hidden="true"]')) continue;
			const name = (
				el.getAttribute('aria-label') ||
				el.textContent ||
				el.getAttribute('placeholder') ||
				el.tagName
			).slice(0, 50);
			if (el.matches('input:not([type=checkbox], [type=radio], [type=range], [type=file]), textarea, select')) {
				if (Number.parseFloat(style.fontSize) < 16) found.push(`"${name}" is set at ${style.fontSize}`);
			}
			// A bare field's target is the box drawn around it (FRM-4).
			const box = el.closest('[data-composite-field]');
			if (box && el.matches('input, textarea')) ({ width, height } = box.getBoundingClientRect());
			// The invisible layer that widens a small control counts (LAY-3).
			const layer = getComputedStyle(el, '::after');
			if (layer.content !== 'none' && layer.position === 'absolute') {
				width = Math.max(width, Number.parseFloat(layer.width) || 0);
				height = Math.max(height, Number.parseFloat(layer.height) || 0);
			}
			if (width < 43.5 || height < 43.5) found.push(`"${name}" is ${Math.round(width)}x${Math.round(height)}px`);
		}
		return found;
	});

const conversation = () => [
	savedChat('c1', 'Arithmetic', [
		{ id: 'u1', role: 'user', content: 'What is 2+2?' },
		{ id: 'a1', role: 'assistant', content: 'It is **4**.', model: 'qwen', modelName: 'Qwen', done: true }
	])
];

for (const path of routes) {
	test(`${path}: nothing is too small to tap, too small to type in or too wide`, async ({ page }) => {
		await mockChat(page, { user: { role: 'admin' }, chats: conversation() });
		await page.route(/\/api\/v1\/(groups|tools|functions|prompts\/tags|benchmarks\/profiles)(\/|$)/, (route) =>
			json(route, [])
		);
		await page.goto(path);
		await expect(page.locator('main, [role=dialog]').last()).toContainText(/\w/, { timeout: 15_000 });
		await page.waitForLoadState('networkidle');
		await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
		expect(await breaches(page)).toEqual([]);
	});
}

test('every row of a menu and of a select can be tapped', async ({ page }) => {
	await mockChat(page, { user: { role: 'admin' }, chats: conversation() });
	await page.goto('/c/c1');
	await page.getByRole('button', { name: 'Chat menu', exact: true }).tap();
	await expect(page.getByRole('menuitem').first()).toBeVisible();
	// Polled: an opening menu grows into place.
	await expect.poll(() => breaches(page)).toEqual([]);

	await page.goto('/?settings=audio');
	await page.getByRole('dialog').getByRole('combobox').first().tap();
	await expect(page.getByRole('option').first()).toBeVisible();
	await expect.poll(() => breaches(page)).toEqual([]);
});

test('the filters of Notes are all on screen (LAY-4)', async ({ page }) => {
	await mockChat(page, { user: { role: 'admin', features: { enable_notes: true } } });
	for (const width of [390, 360]) {
		await page.setViewportSize({ width, height: PHONE.height });
		await page.goto('/notes');
		const grid = page.getByRole('radio', { name: 'Grid' });
		await expect(grid).toBeVisible();
		const box = await grid.boundingBox();
		expect((box?.x ?? width) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
		expect(await grid.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
	}
});

test.describe('the upright screen (LAY-11)', () => {
	const turned = (page: Page) => page.getByTestId('upright-screen');

	test('covers a phone turned sideways, and the page is as it was on turning back', async ({ page }) => {
		const chat = await mockChat(page, { chats: conversation() });
		await page.goto('/c/c1');
		await chat.socket.connected;
		await expect(turned(page)).toHaveCount(0);
		const message = page.getByRole('textbox', { name: 'Message' });
		await message.fill('half a question');
		// Wider than `md` (48 rem) once turned, as phones are: the desktop's layout must not take over underneath.
		const upright = { width: 390, height: 844 };
		await page.setViewportSize(upright);
		await page.getByRole('button', { name: 'Chat menu', exact: true }).tap();
		await expect(page.getByRole('menu')).toBeVisible();

		await page.setViewportSize({ width: upright.height, height: upright.width });
		await expect(turned(page)).toContainText('Turn your phone upright');
		const box = await turned(page).boundingBox();
		expect(box).toEqual({ x: 0, y: 0, width: 844, height: 390 });
		// A tap lands on it, and not on the page or its open menu.
		await page.touchscreen.tap(300, 200);

		await page.setViewportSize(upright);
		await expect(turned(page)).toHaveCount(0);
		await expect(page.getByRole('menu')).toBeVisible();

		// A dialog with something typed in it, and the focus in its field.
		await page.getByRole('menuitem', { name: 'Rename' }).tap();
		const name = page.getByRole('dialog').getByRole('textbox');
		await name.fill('Sums');
		await page.setViewportSize({ width: upright.height, height: upright.width });
		await expect(turned(page)).toBeVisible();
		await page.touchscreen.tap(300, 200);
		await page.setViewportSize(upright);
		await expect(turned(page)).toHaveCount(0);
		await expect(name).toHaveValue('Sums');
		await expect(name).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(message).toHaveText('half a question');
	});

	test('is not shown for an open keyboard, which makes the window wide but does not turn the phone', async ({
		page
	}) => {
		await mockChat(page, { chats: conversation() });
		await page.goto('/c/c1');
		const devtools = await page.context().newCDPSession(page);
		await devtools.send('Emulation.setDeviceMetricsOverride', {
			width: 390,
			height: 340,
			screenWidth: 390,
			screenHeight: 693,
			deviceScaleFactor: 1,
			mobile: true,
			screenOrientation: { type: 'portraitPrimary', angle: 0 }
		});
		await expect.poll(() => page.evaluate(() => window.innerWidth > window.innerHeight)).toBe(true);
		await expect(turned(page)).toHaveCount(0);
	});

	test('is not shown on a tablet held sideways', async ({ page }) => {
		await page.setViewportSize({ width: 1180, height: 820 });
		await mockChat(page, { chats: conversation() });
		await page.goto('/c/c1');
		await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
		await expect(turned(page)).toHaveCount(0);
	});
});

test.describe('on a computer', () => {
	test.use({ hasTouch: false, isMobile: false, viewport: { width: 844, height: 390 } });

	test('a short, wide window never asks to be turned', async ({ page }) => {
		await mockChat(page, { chats: conversation() });
		await page.goto('/c/c1');
		await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
		await expect(page.getByTestId('upright-screen')).toHaveCount(0);
	});
});
