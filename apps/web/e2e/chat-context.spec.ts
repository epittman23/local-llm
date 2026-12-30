import { mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

const reading = (used: number, extra: Record<string, unknown> = {}) => ({
	used,
	estimated: used,
	measured: false,
	window: 65536,
	threshold: 52000,
	breakdown: { system: 2000, tools: 6000, messages: used - 8000 },
	...extra
});
const messages = [
	{ id: 'u1', role: 'user', content: 'Analyse the data' },
	{ id: 'a1', role: 'assistant', content: 'Working on it.', model: 'qwen', done: true, context: reading(20000) }
];

test.describe('the context meter, wide', () => {
	test.use({ viewport: { width: 1440, height: 810 } });

	test("a stored reading shows, and the reply's readings move it", async ({ page }) => {
		const chat = await mockChat(page, {
			chats: [
				savedChat('c1', 'Analysis', messages),
				savedChat('c2', 'Never measured', [{ ...messages[0] }, { ...messages[1], context: undefined }])
			]
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		const meter = page.getByTestId('context-meter');
		await expect(meter).toHaveAccessibleName('Context: 30% of the window used');
		await expect(meter).toHaveAttribute('data-level', 'ok');

		await page.getByRole('textbox', { name: 'Message' }).fill('Now the full report');
		await page.keyboard.press('Enter');
		await expect.poll(() => chat.seen.completions.length).toBe(1);
		// The new reply's first request, then a continuation near the threshold.
		chat.event('chat:context', reading(30000));
		await expect(meter).toHaveAccessibleName('Context: 45% of the window used');
		chat.event(
			'chat:context',
			reading(53500, { breakdown: { system: 2000, tools: 6000, messages: 12000, steps: 33500 } })
		);
		await expect(meter).toHaveAttribute('data-level', 'near');
		chat.event('chat:context', reading(53500, { measured: true }));
		await expect(meter).toHaveAccessibleName(
			'Context: 81% of the window used. Past where earlier steps are summarized'
		);

		// The meter opens the chat sidebar on its Context tab, which holds the breakdown.
		await meter.click();
		const panel = page.getByRole('complementary', { name: 'Activity' });
		await expect(panel.getByRole('tab', { name: 'Context' })).toHaveAttribute('aria-selected', 'true');
		const breakdown = panel.getByTestId('context-breakdown');
		await expect(breakdown).toContainText('53,500 of 65,536 tokens (81%)');
		await expect(breakdown).toContainText('Earlier steps are summarized from 52,000 tokens.');
		await expect(breakdown).toContainText('Measured by the model server; the parts are estimates.');
		await expect(breakdown).toContainText('Past where earlier steps are summarized');
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);
		await expect(meter).toBeFocused();

		// A chat with no reading yet shows no meter.
		await page.goto('/c/c2');
		await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
		await expect(page.getByTestId('context-meter')).toHaveCount(0);
	});

	test('without a known window it shows the tokens used', async ({ page }) => {
		const chat = await mockChat(page, {
			chats: [
				savedChat('c1', 'Analysis', [
					messages[0],
					{ ...messages[1], context: reading(12345, { window: null, threshold: null }) }
				])
			]
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		const meter = page.getByTestId('context-meter');
		await expect(meter).toHaveAccessibleName('Context: 12,345 tokens used');
		await expect(meter.getByTestId('context-ring')).toHaveCount(0);
	});
});

test.describe('the context meter, phone', () => {
	test.use({ viewport: { width: 390, height: 693 }, hasTouch: true, isMobile: true });

	test('is a 44 px target that opens the chat sidebar on Context on a tap', async ({ page }) => {
		const chat = await mockChat(page, { chats: [savedChat('c1', 'Analysis', messages)] });
		await page.goto('/c/c1');
		await chat.socket.connected;
		const meter = page.getByTestId('context-meter');
		const box = await meter.boundingBox();
		expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
		expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
		// In the bar, just left of the chat's menu.
		await expect(meter).toHaveText('30');
		const menu = await page.getByRole('button', { name: 'Chat menu', exact: true }).boundingBox();
		expect(box && menu && menu.x - (box.x + box.width)).toBeLessThanOrEqual(8);
		await meter.tap();
		const sheet = page.getByRole('dialog', { name: 'Activity' });
		await expect(sheet.getByRole('tab', { name: 'Context' })).toHaveAttribute('aria-selected', 'true');
		await expect(sheet.getByTestId('context-breakdown')).toContainText('20,000 of 65,536 tokens (30%)');
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	});
	test('without a known window it still shows the tokens used', async ({ page }) => {
		const chat = await mockChat(page, {
			chats: [
				savedChat('c1', 'Analysis', [
					messages[0],
					{ ...messages[1], context: reading(12345, { window: null, threshold: null }) }
				])
			]
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		const meter = page.getByTestId('context-meter');
		await expect(meter).toBeVisible();
		await expect(meter).toHaveText('12k');
		expect((await meter.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
	});
});
