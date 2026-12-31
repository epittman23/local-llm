import { mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

test('the effort chosen in the composer is saved with the chat, sent, and shown in Controls', async ({ page }) => {
	const chat = await mockChat(page, {
		chats: [
			savedChat('c1', 'Arithmetic', [
				{ id: 'u1', role: 'user', content: 'What is 2+2?' },
				{ id: 'a1', role: 'assistant', content: 'It is 4', model: 'qwen', modelName: 'Qwen', done: true }
			])
		]
	});
	await page.route('**/api/v1/models/model/reasoning*', (route) =>
		route.fulfill({ json: { known: true, levels: ['low', 'high'], off: true } })
	);
	await page.goto('/c/c1');
	await page.getByRole('button', { name: 'Reasoning effort: Default effort' }).click();
	await expect(page.getByRole('menuitemradio')).toHaveText(['Default', 'Off', 'Low', 'High']);
	await page.getByRole('menuitemradio', { name: 'Low' }).click();
	await expect(page.getByRole('button', { name: 'Reasoning effort: Low' })).toBeVisible();
	await expect.poll(() => chat.seen.updates.at(-1)?.chat?.params?.reasoning_effort).toBe('low');

	await page.getByTestId('chat-sidebar-button').click();
	const panel = page.getByRole('complementary', { name: 'Activity' });
	await panel.getByRole('button', { name: /^Controls/ }).click();
	await expect(panel.getByRole('textbox', { name: 'Reasoning effort' })).toHaveValue('low');

	await page.getByRole('textbox', { name: 'Message' }).fill('And 3+3?');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0].params.reasoning_effort).toBe('low');
});
