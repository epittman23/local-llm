import { mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

const messages = [
	{ id: 'u1', role: 'user', content: 'Analyse the data' },
	{ id: 'a1', role: 'assistant', content: 'Working on it.', model: 'qwen', done: true }
];
const step = (id: string, content: string, status: string) => ({ id, content, status });

test.describe('the plan above the composer, wide', () => {
	test.use({ viewport: { width: 1440, height: 810 } });

	test("a stored plan shows, and the reply's plan events fill and finish it", async ({ page }) => {
		const chat = await mockChat(page, {
			chats: [
				savedChat('c1', 'Analysis', messages, {
					tasks: [step('1', 'Load the data', 'completed'), step('2', 'Fit the model', 'in_progress')]
				}),
				savedChat('c2', 'No plan', messages)
			]
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		const plan = page.getByRole('region', { name: 'Plan' });
		const header = plan.getByRole('button', { name: /^Plan/ });
		// Unfinished: open. Plain lines like a reply's steps: no box.
		await expect(header).toHaveAttribute('aria-expanded', 'true');
		await expect(header).toContainText('Plan·1 of 2 done');
		expect(await plan.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
		// Open, its first line has no fill either: no header bar.
		await page.mouse.move(0, 0);
		expect(await header.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
		// No reply is running, so the step a reply left in progress reads as to do.
		await expect(plan.getByRole('listitem')).toHaveText([/Done: Load the data/, /To do: Fit the model/]);
		await expect(plan.locator('li[aria-current="step"]')).toHaveCount(0);

		// A new reply replaces the plan and works through it.
		await page.getByRole('textbox', { name: 'Message' }).fill('Now the full report');
		await page.keyboard.press('Enter');
		await expect.poll(() => chat.seen.completions.length).toBe(1);
		const next = [step('a', 'Read the files', 'in_progress'), step('b', 'Write the report', 'pending')];
		chat.event('chat:message:tasks', { tasks: next });
		await expect(header).toContainText('0 of 2 done');
		await expect(plan.getByRole('listitem')).toHaveText([/In progress: Read the files/, /To do: Write the report/]);
		chat.event('chat:completion', {
			output: [
				{
					type: 'function_call',
					id: 'c1',
					call_id: 'c1',
					name: 'create_tasks',
					arguments: JSON.stringify({ tasks: next }),
					status: 'completed'
				}
			]
		});
		const reply = page.getByTestId('response-message').last();
		await expect(reply.getByTestId('reply-step')).toContainText('Made a plan of 2 steps');

		chat.event('chat:message:tasks', {
			tasks: [step('a', 'Read the files', 'completed'), step('b', 'Write the report', 'completed')]
		});
		await expect(header).toContainText('2 of 2 done');
		// Still open while the reply runs; collapsed once it ends with nothing left to do.
		await expect(header).toHaveAttribute('aria-expanded', 'true');
		await chat.stream('Done.');
		await expect(header).toHaveAttribute('aria-expanded', 'false');
		await expect(plan.getByRole('list')).toHaveCount(0);

		// Opened by hand, it stays open for this chat.
		await header.click();
		await expect(plan.getByRole('listitem')).toHaveCount(2);

		// Another chat has its own plan: none here.
		await page.goto('/c/c2');
		await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
		await expect(page.getByRole('region', { name: 'Plan' })).toHaveCount(0);
	});

	test('the whole plan is the first section of Activity; a chat without one has no such section', async ({ page }) => {
		const chat = await mockChat(page, {
			chats: [
				savedChat('c1', 'Analysis', messages, {
					tasks: [step('1', 'Load the data', 'completed'), step('2', 'Fit the model', 'in_progress')]
				}),
				savedChat('c2', 'No plan', messages)
			]
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		await page.getByTestId('chat-sidebar-button').click();
		const panel = page.getByRole('complementary', { name: 'Activity' });
		const plan = panel.getByRole('region', { name: 'Plan' });
		await expect(plan).toContainText('1 of 2 done');
		// No reply is running, so the step left in progress reads as to do, as on the pinned plan (planAtRest, #1211).
		await expect(plan.getByRole('listitem')).toHaveText([/Done: Load the data/, /To do: Fit the model/]);
		await expect(panel.locator('li[aria-current="step"]')).toHaveCount(0);
		// It follows the reply's plan events, as the pinned plan does.
		chat.socket.emit('events', {
			chat_id: 'c1',
			message_id: 'a1',
			data: {
				type: 'chat:message:tasks',
				data: { tasks: [step('1', 'Load the data', 'completed'), step('2', 'Fit the model', 'completed')] }
			}
		});
		await expect(plan.getByRole('listitem')).toHaveText([/Done: Load the data/, /Done: Fit the model/]);

		await page.goto('/c/c2');
		await page.getByTestId('chat-sidebar-button').click();
		await expect(panel.getByRole('button', { name: /^Controls/ })).toBeVisible();
		await expect(plan).toHaveCount(0);
		await expect(panel.getByRole('heading', { name: 'Nothing here yet' })).toBeVisible();
	});

	test('a plan event for another chat is not shown', async ({ page }) => {
		const chat = await mockChat(page, { chats: [savedChat('c1', 'Analysis', messages)] });
		await page.goto('/c/c1');
		await chat.socket.connected;
		await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
		chat.socket.emit('events', {
			chat_id: 'sub1',
			message_id: 'x',
			data: { type: 'chat:message:tasks', data: { tasks: [step('1', 'A sub-agent step', 'pending')] } }
		});
		chat.socket.emit('events', {
			chat_id: 'c1',
			message_id: 'a1',
			data: { type: 'chat:message:tasks', data: { tasks: [step('1', 'Own step', 'pending')] } }
		});
		const plan = page.getByRole('region', { name: 'Plan' });
		await expect(plan.getByRole('listitem')).toHaveText([/Own step/]);
	});
});

test.describe('the plan above the composer, phone', () => {
	test.use({ viewport: { width: 390, height: 693 }, hasTouch: true, isMobile: true });

	test('starts collapsed to its header, naming the step in progress, and opens on a tap', async ({ page }) => {
		// A reply still running when the page opens, so its step is in progress.
		const running = [messages[0], { ...messages[1], done: false }];
		const chat = await mockChat(page, {
			chats: [
				savedChat('c1', 'Analysis', running, {
					tasks: [
						step('1', 'Load the data', 'completed'),
						step('2', 'Fit the model', 'in_progress'),
						step('3', 'Plot the residuals', 'pending')
					]
				})
			]
		});
		await page.route('**/api/tasks/chat/c1', (route) => route.fulfill({ json: { task_ids: ['t1'] } }));
		await page.goto('/c/c1');
		await chat.socket.connected;
		const plan = page.getByRole('region', { name: 'Plan' });
		const header = plan.getByRole('button', { name: /^Plan/ });
		await expect(header).toHaveAttribute('aria-expanded', 'false');
		await expect(header).toContainText('1 of 3 done');
		await expect(header).toContainText('Fit the model');
		const box = await header.boundingBox();
		expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
		await header.tap();
		await expect(plan.getByRole('listitem')).toHaveCount(3);
		// The page itself never scrolls sideways (LAY-4).
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	});
});
