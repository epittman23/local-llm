import { expectAccessible } from './accessibility';
import { mockChat, savedChat } from './chat-helpers';
import { test } from './test';

// The pages with their own spec are scanned there, on that spec's data.

test("the interface standard's page, every shared component on it, has no accessibility findings", async ({ page }) => {
	test.slow();
	await page.goto('/ui');
	await expectAccessible(page, page.getByText(/^All \d+ colour promises hold in this theme\.$/));
});

test('a chat has no accessibility findings', async ({ page }) => {
	await mockChat(page, {
		chats: [
			savedChat('c1', 'Arithmetic', [
				{ id: 'u1', role: 'user', content: 'What is 2+2?' },
				{
					id: 'a1',
					role: 'assistant',
					content: 'It is **4**.\n\n```python\nprint(2 + 2)\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |',
					model: 'qwen',
					modelName: 'Qwen',
					done: true
				}
			])
		]
	});
	await page.goto('/c/c1');
	await expectAccessible(page, page.getByText('It is 4.'));
});
