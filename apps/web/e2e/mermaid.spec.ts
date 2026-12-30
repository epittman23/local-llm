import { mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

const withDiagram = (code: string) => [
	savedChat('c1', 'Chat', [
		{ id: 'u1', role: 'user', content: 'Draw it' },
		{
			id: 'a1',
			role: 'assistant',
			content: `\`\`\`mermaid\n${code}\n\`\`\``,
			model: 'qwen',
			modelName: 'Qwen',
			done: true
		}
	])
];

test('a mermaid fence is drawn as a diagram', async ({ page }) => {
	await mockChat(page, { chats: withDiagram('flowchart TD\n  A[Start] --> B[Finish]') });
	await page.goto('/c/c1');
	const diagram = page.getByTestId('response-message').locator('svg[id^="mermaid-"]');
	await expect(diagram).toBeVisible();
	await expect(diagram).toContainText('Start');
	await expect(diagram).toContainText('Finish');
});

// The SVG goes into the page as it is, so mermaid's strict mode is what keeps a model's diagram from running anything.
test('a diagram brings no script, handler or script link into the page', async ({ page }) => {
	const code = [
		'flowchart TD',
		'  A["<img src=x onerror=alert(1)><script>alert(1)</script>first"] --> B[second]',
		'  click A call alert(1)',
		'  click B "javascript:alert(1)"'
	].join('\n');
	let dialogs = 0;
	page.on('dialog', (dialog) => {
		dialogs += 1;
		void dialog.dismiss();
	});
	await mockChat(page, { chats: withDiagram(code) });
	await page.goto('/c/c1');
	const diagram = page.getByTestId('response-message').locator('svg[id^="mermaid-"]');
	await expect(diagram).toContainText('second');
	await diagram.getByText('second').click();
	await expect(diagram.locator('script, [onerror], [onclick]')).toHaveCount(0);
	const links = await diagram
		.locator('a')
		.evaluateAll((all) => all.map((a) => a.getAttribute('href') ?? a.getAttribute('xlink:href') ?? ''));
	expect(links.filter((href) => /^\s*javascript:/i.test(href))).toEqual([]);
	expect(dialogs).toBe(0);
});
