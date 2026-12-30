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

test('a mermaid fence is drawn as a diagram, in the classic dark theme', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
	await mockChat(page, { chats: withDiagram('flowchart TD\n  A[Start] --> B[Finish]') });
	await page.goto('/c/c1');
	const diagram = page.getByTestId('response-message').locator('svg[id^="mermaid-"]');
	await expect(diagram).toBeVisible();
	await expect(diagram).toContainText('Start');
	await expect(diagram).toContainText('Finish');
	// classic-dark's box colour; mermaid's plain `dark` is purple with a shadow.
	await expect(diagram).toHaveAttribute('style', /#1f2020/);
	await expect(diagram.locator('rect[filter]')).toHaveCount(0);
});

// The SVG goes into the page as mermaid wrote it, so mermaid alone keeps a model's diagram from running anything.
test('a diagram brings no script, handler or script link into the page', async ({ page }) => {
	const code = [
		'flowchart TD',
		'  A["<img src=x onerror=alert(1)><script>alert(1)</script>first"] --> B[second]',
		'  click A call alert(1)',
		'  click B "javascript:alert(1)"',
		'  B --> C[third]',
		'  click C "https://example.com/"'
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
	// The ordinary link is there, so links are drawn; the script one is not.
	expect(links).toEqual(['https://example.com/']);
	expect(dialogs).toBe(0);
});
