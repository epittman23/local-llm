import { json, mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

const reading = (used: number) => ({
	used,
	estimated: used,
	measured: false,
	window: 200000,
	threshold: 100000,
	breakdown: { system: 1000, tools: 5000, messages: used - 6000 }
});
const messages = (used: number) => [
	{ id: 'u1', role: 'user', content: 'Analyse the data' },
	{
		id: 'a1',
		role: 'assistant',
		content: 'Done.',
		model: 'qwen',
		modelName: 'Qwen',
		done: true,
		context: reading(used)
	}
];

test('/compact summarizes the chat, says so while it works, holds a message sent meanwhile, and the meter falls', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 810 });
	const saved = savedChat('c1', 'Analysis', messages(96000));
	const chat = await mockChat(page, { chats: [saved] });
	let finish = () => {};
	const working = new Promise<void>((done) => {
		finish = done;
	});
	let asked = 0;
	await page.route('**/api/v1/chats/c1/compact', async (route) => {
		asked++;
		await working;
		Object.assign(saved, savedChat('c1', 'Analysis', messages(12000)));
		await json(route, { ok: true, compacted: true, context: reading(12000) });
	});
	await page.goto('/c/c1');
	await chat.socket.connected;
	const meter = page.getByTestId('context-meter');
	await expect(meter).toHaveAccessibleName('Context: 96% used');

	const box = page.getByRole('textbox', { name: 'Message' });
	await box.fill('/compact');
	await expect(page.getByRole('option', { name: /\/compact/ })).toBeVisible();
	await box.press('Enter');
	await expect(page.getByText('Summarizing earlier messages…')).toBeVisible();
	await expect(box).toBeFocused();
	await box.fill('Now the report');
	await box.press('Enter');
	await expect(page.getByRole('list', { name: 'Queued messages' })).toContainText('Now the report');
	expect(chat.seen.completions).toHaveLength(0);

	// An editor opened meanwhile keeps its text when the chat is loaded again.
	await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
	const editor = page.getByRole('textbox', { name: 'Edit message' });
	await editor.fill('Analyse it again');

	finish();
	await expect(page.getByText('Chat compacted: about 12,000 tokens, down from 96,000 tokens')).toBeVisible();
	await expect(page.getByText('Summarizing earlier messages…')).toHaveCount(0);
	await expect(meter).toHaveAccessibleName('Context: 12% used');
	await expect(editor).toHaveValue('Analyse it again');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(asked).toBe(1);
});

test('/compact says why it did nothing', async ({ page }) => {
	const chat = await mockChat(page, { chats: [savedChat('c1', 'Analysis', messages(2000))] });
	const answers: Record<string, unknown>[] = [
		{ compacted: false, reason: 'too_short' },
		{ compacted: false, reason: 'disabled' }
	];
	await page.route('**/api/v1/chats/c1/compact', (route) => {
		const answer = answers.shift();
		return answer
			? json(route, answer)
			: route.fulfill({ status: 502, json: { detail: 'The model wrote no summary.' } });
	});
	await page.goto('/c/c1');
	await chat.socket.connected;
	const box = page.getByRole('textbox', { name: 'Message' });
	for (const said of [
		'There is nothing to compact yet.',
		'Context compaction is off. Turn it on in Admin > Settings > Tasks & prompts.',
		'The chat could not be compacted'
	]) {
		await box.fill('/compact');
		await box.press('Enter');
		await expect(page.getByText(said)).toBeVisible();
	}
	expect(chat.seen.completions).toHaveLength(0);
});
