import type { Page } from '@playwright/test';
import { json, mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

// The Agents tab of the Workspace panel and a sub-agent's own chat
// (docs/plans/chat-visibility.md, Phase 3), on the mocked backend.

type Rec = Record<string, unknown>;
const reading = (used: number) => ({
	used,
	estimated: used,
	measured: false,
	window: 65536,
	threshold: 52000,
	breakdown: { system: 2000, tools: 6000, messages: used - 8000 }
});
const now = () => Math.floor(Date.now() / 1000);
const row = (id: string, task: string, state: string, extra: Rec = {}) => ({
	id,
	title: `Sub-agent: ${task}`,
	task,
	mode: 'foreground',
	state,
	started_at: now() - 90,
	duration: 90,
	context: null,
	last_step: null,
	...extra
});
const parentMessages = [
	{ id: 'u1', role: 'user', content: 'Analyse the survey' },
	{ id: 'a1', role: 'assistant', content: 'Two sub-agents are on it.', model: 'qwen', done: true }
];
const subagentChat = (id: string, done: boolean) =>
	savedChat(
		id,
		'Sub-agent: Check the data',
		[
			{ id: 'su1', role: 'user', content: 'Check the data' },
			{ id: 'sa1', role: 'assistant', content: done ? 'All 412 rows are complete.' : '', model: 'qwen', done }
		],
		{
			meta: { internal: true, type: 'subagent', parent_chat_id: 'c1', mode: 'foreground', assistant_message_id: 'sa1' }
		}
	);

/** A `chat:subagents` event on the parent's channel: it names no message. */
const subagentEvent = (chat: Awaited<ReturnType<typeof mockChat>>, data: Rec) =>
	chat.socket.emit('events', { chat_id: 'c1', message_id: null, data: { type: 'chat:subagents', data } });

/** The sub-agent's chat still has its task: its reply is being written. */
const running = (page: Page, id: string) =>
	page.route(`**/api/tasks/chat/${id}`, (route) => json(route, { task_ids: [`task-${id}`] }));

test.describe('the Agents tab, wide', () => {
	test.use({ viewport: { width: 1440, height: 810 } });

	test('the header counts the running ones and opens the panel, which follows events, stops one and opens one', async ({
		page
	}) => {
		const chat = await mockChat(page, {
			chats: [savedChat('c1', 'Survey analysis', parentMessages), subagentChat('s1', true)],
			subagents: {
				c1: [
					row('s2', 'Fit the regression', 'running', {
						mode: 'background',
						context: reading(20000),
						last_step: {
							type: 'function_call',
							id: 'call1',
							call_id: 'call1',
							name: 'bash',
							arguments: JSON.stringify({ command: 'python fit.py', description: 'Fit the model' }),
							status: 'in_progress'
						}
					}),
					row('s1', 'Check the data', 'done')
				]
			}
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		const button = page.getByTestId('agents-button');
		await expect(button).toHaveText('1 agent running');
		await button.click();
		const panel = page.getByRole('complementary', { name: 'Workspace' });
		await expect(panel).toBeVisible();
		await expect(panel.getByRole('tab', { name: 'Agents' })).toHaveAttribute('aria-selected', 'true');
		const rows = panel.getByTestId('subagent-row');
		await expect(rows).toHaveCount(2);
		const fit = rows.first();
		await expect(fit).toContainText('Fit the regression');
		await expect(fit).toContainText('Running');
		await expect(fit).toContainText('Background');
		await expect(fit).toContainText('Fit the model');
		await expect(fit.getByTestId('context-meter')).toHaveAccessibleName('Context: 30% of the window used');

		// A new reading moves its meter at once.
		chat.subagents.c1[0] = { ...chat.subagents.c1[0], context: reading(40000) };
		subagentEvent(chat, { id: 's2', context: reading(40000) });
		await expect(fit.getByTestId('context-meter')).toHaveAccessibleName('Context: 61% of the window used');

		// Stop goes through the task-stop path.
		await fit.getByRole('button', { name: 'Stop Fit the regression' }).click();
		await expect.poll(() => chat.seen.stops.some((u) => u.endsWith('/api/tasks/chat/s2/stop'))).toBe(true);
		// Its end arrives as an event: the row and the header change.
		chat.subagents.c1[0] = { ...chat.subagents.c1[0], state: 'cancelled' };
		subagentEvent(chat, { id: 's2', state: 'cancelled' });
		await expect(fit).toContainText('Cancelled');
		await expect(fit.getByRole('button', { name: /^Stop/ })).toHaveCount(0);
		await expect(button).toHaveText('Agents');

		// A row opens the sub-agent's chat, which says whose it is and links back.
		await rows
			.nth(1)
			.getByRole('button', { name: /^Check the data/ })
			.click();
		await expect(page).toHaveURL(/\/c\/s1$/);
		await expect(panel).toHaveCount(0);
		const banner = page.getByTestId('subagent-banner');
		await expect(banner).toContainText('Sub-agent of Survey analysis.');
		await expect(banner).toContainText('Its parent chat is not told about messages you send here.');
		await banner.getByRole('link', { name: 'Survey analysis' }).click();
		await expect(page).toHaveURL(/\/c\/c1$/);
	});

	test('one occupant at a time: Controls closes the Workspace panel, and the panel closes Controls', async ({
		page
	}) => {
		const chat = await mockChat(page, {
			chats: [savedChat('c1', 'Survey analysis', parentMessages)],
			subagents: { c1: [row('s1', 'Check the data', 'done')] }
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		await page.getByRole('button', { name: 'Controls' }).click();
		await expect(page.getByRole('complementary', { name: 'Controls' })).toBeVisible();
		await page.getByTestId('agents-button').click();
		await expect(page.getByRole('complementary', { name: 'Workspace' })).toBeVisible();
		await expect(page.getByRole('complementary', { name: 'Controls' })).toHaveCount(0);
		await page.getByRole('button', { name: 'Controls' }).click();
		await expect(page.getByRole('complementary', { name: 'Workspace' })).toHaveCount(0);
		await expect(page.getByRole('complementary', { name: 'Controls' })).toBeVisible();
	});

	test('a chat without sub-agents has no Agents button', async ({ page }) => {
		const chat = await mockChat(page, { chats: [savedChat('c1', 'Survey analysis', parentMessages)] });
		await page.goto('/c/c1');
		await chat.socket.connected;
		await expect.poll(() => chat.seen.subagentLists).toContain('c1');
		await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
		await expect(page.getByTestId('agents-button')).toHaveCount(0);
	});

	test('a message written in a running sub-agent’s chat goes to the sub-agent', async ({ page }) => {
		const chat = await mockChat(page, {
			chats: [savedChat('c1', 'Survey analysis', parentMessages), subagentChat('sub1', false)]
		});
		await running(page, 'sub1');
		await page.goto('/c/sub1');
		await chat.socket.connected;
		await expect(page.getByTestId('subagent-banner')).toContainText(
			'A message you send now reaches it before its next step.'
		);
		const box = page.getByRole('textbox', { name: 'Message' });
		await box.fill('Use the 2025 file instead');
		await page.keyboard.press('Enter');
		await expect.poll(() => chat.seen.steers).toEqual([{ id: 'sub1', content: 'Use the 2025 file instead' }]);
		await expect(page.getByText('Sent. The sub-agent reads it before its next step.')).toBeVisible();
		await expect(box).toHaveValue('');
		expect(chat.seen.completions).toHaveLength(0);
	});

	test('a message to a sub-agent that has just finished becomes a turn in its chat', async ({ page }) => {
		const chat = await mockChat(page, {
			chats: [savedChat('c1', 'Survey analysis', parentMessages), subagentChat('sub1', false)],
			steer: 'finished'
		});
		await running(page, 'sub1');
		await page.goto('/c/sub1');
		await chat.socket.connected;
		await page.getByRole('textbox', { name: 'Message' }).fill('And plot it');
		await page.keyboard.press('Enter');
		await expect.poll(() => chat.seen.steers).toHaveLength(1);
		await expect(page.getByText('The sub-agent had finished, so your message starts a new turn.')).toBeVisible();
		// It waits for the reply still shown to end, then goes as the chat's next turn.
		chat.socket.emit('events', {
			chat_id: 'sub1',
			message_id: 'sa1',
			data: { type: 'chat:completion', data: { done: true, content: 'Done.' } }
		});
		await expect.poll(() => chat.seen.completions.length).toBe(1);
		expect(chat.seen.completions[0].chat_id).toBe('sub1');
	});
});

test.describe('the Agents tab, phone', () => {
	test.use({ viewport: { width: 390, height: 693 }, hasTouch: true, isMobile: true });

	test('a 44 px count in the app bar opens the panel as a sheet; its rows open the chat, with no sideways scroll', async ({
		page
	}) => {
		const chat = await mockChat(page, {
			chats: [savedChat('c1', 'Survey analysis', parentMessages), subagentChat('s1', true)],
			subagents: {
				c1: [
					row('s2', 'Fit the regression and check its residuals with a long task name', 'running', {
						context: reading(20000)
					}),
					row('s1', 'Check the data', 'done')
				]
			}
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		const button = page.getByRole('button', { name: '1 agent running' });
		await expect(button).toHaveText('1');
		const box = await button.boundingBox();
		expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
		expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
		await button.tap();
		const sheet = page.getByRole('dialog', { name: 'Workspace' });
		await expect(sheet).toBeVisible();
		const tab = sheet.getByRole('tab', { name: 'Agents' });
		expect((await tab.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		const stop = sheet.getByRole('button', { name: /^Stop / });
		const stopBox = await stop.boundingBox();
		expect(stopBox?.height ?? 0).toBeGreaterThanOrEqual(44);
		expect(stopBox?.width ?? 0).toBeGreaterThanOrEqual(44);
		const meter = sheet.getByTestId('context-meter');
		expect((await meter.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
		await sheet.getByRole('button', { name: /^Check the data/ }).tap();
		await expect(page).toHaveURL(/\/c\/s1$/);
		await expect(sheet).toHaveCount(0);
		await expect(page.getByTestId('subagent-banner')).toContainText('Sub-agent of Survey analysis.');
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	});
});
