import type { Page } from '@playwright/test';
import { json, mockChat } from './chat-helpers';
import { expect, test } from './test';

async function mockExtras(page: Page) {
	const seen = { uploads: 0, urls: [] as string[] };
	await page.route(/\/api\/v1\/files\/(\?|$)/, async (route) => {
		seen.uploads++;
		return json(route, {
			id: `file${seen.uploads}`,
			filename: 'report.pdf',
			meta: { content_type: 'application/pdf', collection_name: 'file-col' }
		});
	});
	await page.route(/\/api\/v1\/files\/[^/]+\/process\/status/, (route) =>
		route.fulfill({
			status: 200,
			contentType: 'text/event-stream',
			body: 'data: {"status":"completed"}\n\ndata: [DONE]\n\n'
		})
	);
	await page.route('**/api/v1/retrieval/process/url*', async (route) => {
		const body = route.request().postDataJSON();
		seen.urls.push(body.url);
		return json(route, {
			status: true,
			collection_name: 'web-col',
			name: 'Example page',
			content: 'page text',
			url: body.url
		});
	});
	await page.route('**/api/v1/prompts/', (route) =>
		json(route, [
			{
				command: 'summary',
				title: 'Summarize',
				content: 'Summarize this for {{USER_NAME}} in {{tone | select:options=["short","long"]}}'
			}
		])
	);
	await page.route(/\/api\/v1\/skills\/(\?|$)/, (route) =>
		json(route, [
			{ id: 'code-review', name: 'Code Review', description: 'Review a diff for bugs', is_active: true },
			{ id: 'paused', name: 'Paused', description: 'Switched off', is_active: false }
		])
	);
	await page.route(/\/api\/v1\/knowledge\/search/, (route) =>
		json(route, { items: [{ id: 'kb1', name: 'Handbook', description: 'Company handbook' }], total: 1 })
	);
	await page.route(/\/api\/v1\/knowledge\/files\/search/, (route) => json(route, { items: [], total: 0 }));
	await page.route(/\/api\/v1\/tools\/(\?|$)/, (route) => json(route, [{ id: 'calc', name: 'Calculator' }]));
	return seen;
}

test('upload a document: it shows as attached and goes with the message', async ({ page }) => {
	const chat = await mockChat(page);
	const seen = await mockExtras(page);
	await page.goto('/');
	await chat.socket.connected;
	await page
		.getByLabel('Upload files')
		.setInputFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
	await expect(page.getByTestId('input-file')).toContainText('report.pdf');
	await expect(page.getByTestId('input-file').locator('.animate-spin')).toHaveCount(0);
	await page.getByRole('textbox', { name: 'Message' }).fill('Summarize the report');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	const body = chat.seen.completions[0];
	expect(body.user_message.files[0]).toMatchObject({
		type: 'file',
		id: 'file1',
		name: 'report.pdf',
		status: 'uploaded'
	});
	expect(body.files).toEqual([expect.objectContaining({ id: 'file1' })]);
	expect(seen.uploads).toBe(1);
	await expect(page.getByTestId('input-file')).toHaveCount(0);
	await expect(page.getByTestId('user-message')).toContainText('report.pdf');
});

test('attach a web page from the menu, and one typed after #', async ({ page }) => {
	const chat = await mockChat(page);
	const seen = await mockExtras(page);
	await page.goto('/');
	await page.getByRole('button', { name: 'Attach' }).click();
	await page.getByRole('menuitem', { name: 'Attach a web page' }).click();
	await expect(page.getByRole('dialog', { name: 'Attach a web page' })).toBeVisible();
	await page.getByLabel('Webpage URLs').fill('https://example.com/a');
	await page.getByRole('button', { name: 'Add' }).click();
	await expect(page.getByTestId('input-file')).toContainText('Example page');

	const box = page.getByRole('textbox', { name: 'Message' });
	await box.pressSequentially('#https://example.org/b');
	await page
		.getByRole('listbox', { name: 'Suggestions' })
		.getByRole('option', { name: /example\.org/ })
		.click();
	await expect(page.getByTestId('input-file')).toHaveCount(2);
	expect(seen.urls).toEqual(['https://example.com/a', 'https://example.org/b']);
	await expect(box).toHaveValue('');
	await box.fill('read these');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0].files.map((f: any) => f.type)).toEqual(['text', 'text']);
});

/** Attaches a web page whose processing answers only when `finish` is called (with `ok: false`, a failure). */
async function attachSlowPage(page: Page) {
	let finish: (ok?: boolean) => void = () => {};
	const answered = new Promise<boolean>((resolve) => {
		finish = (ok = true) => resolve(ok);
	});
	await page.route('**/api/v1/retrieval/process/url*', async (route) => {
		const ok = await answered;
		if (!ok) return json(route, { detail: 'The page could not be fetched.' }, 500);
		return json(route, { status: true, collection_name: 'web-col', name: 'Slow page', content: 'text', url: 'u' });
	});
	await page.getByRole('button', { name: 'Attach' }).click();
	await page.getByRole('menuitem', { name: 'Attach a web page' }).click();
	await page.getByLabel('Webpage URLs').fill('https://example.com/slow');
	await page.getByRole('button', { name: 'Add' }).click();
	await expect(page.getByTestId('input-file').locator('.animate-spin')).toHaveCount(1);
	return finish;
}

test('Enter while a page is still processing sends once it is done', async ({ page }) => {
	const chat = await mockChat(page);
	await mockExtras(page);
	await page.goto('/');
	await chat.socket.connected;
	const finish = await attachSlowPage(page);
	const box = page.getByRole('textbox', { name: 'Message' });
	await box.fill('read this');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('status').filter({ hasText: 'Sends when the upload finishes' })).toBeVisible();
	finish();
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0].user_message.content).toBe('read this');
	expect(chat.seen.completions[0].files).toEqual([expect.objectContaining({ type: 'text', name: 'Slow page' })]);
	await expect(page.getByText('Sends when the upload finishes')).toHaveCount(0);
});

test('a held send is let go when the text changes meanwhile', async ({ page }) => {
	const chat = await mockChat(page);
	await mockExtras(page);
	await page.goto('/');
	await chat.socket.connected;
	const finish = await attachSlowPage(page);
	const box = page.getByRole('textbox', { name: 'Message' });
	await box.fill('read this');
	await page.keyboard.press('Enter');
	await expect(page.getByText('Sends when the upload finishes')).toBeVisible();
	// Writing more: the message is not finished, so it does not go.
	await box.pressSequentially(' and');
	await expect(page.getByText('Sends when the upload finishes')).toHaveCount(0);
	finish();
	await expect(page.getByTestId('input-file').locator('.animate-spin')).toHaveCount(0);
	await expect(box).toHaveValue('read this and');
});

test('a held send is let go when its upload fails: the message does not go without the file', async ({ page }) => {
	const chat = await mockChat(page);
	await mockExtras(page);
	await page.goto('/');
	await chat.socket.connected;
	const finish = await attachSlowPage(page);
	const box = page.getByRole('textbox', { name: 'Message' });
	await box.fill('read this');
	await page.keyboard.press('Enter');
	await expect(page.getByText('Sends when the upload finishes')).toBeVisible();
	finish(false);
	await expect(page.getByTestId('input-file')).toHaveCount(0);
	await expect(page.getByText('Sends when the upload finishes')).toHaveCount(0);
	await expect(box).toHaveValue('read this');
});

test('# offers knowledge, + inserts a prompt and asks for its variables, @ picks a model for one message', async ({
	page
}) => {
	const chat = await mockChat(page);
	await mockExtras(page);
	await page.goto('/');
	await chat.socket.connected;
	const box = page.getByRole('textbox', { name: 'Message' });
	await box.pressSequentially('#hand');
	await page.getByRole('option', { name: /Handbook/ }).click();
	await expect(page.getByTestId('input-file')).toContainText('Handbook');

	await page.getByRole('button', { name: 'Attach' }).click();
	await page.getByRole('menuitem', { name: 'Insert prompt' }).click();
	await page
		.getByRole('dialog', { name: 'Insert prompt' })
		.getByRole('option', { name: /Summarize/ })
		.click();
	const dialog = page.getByRole('dialog', { name: 'Input Variables' });
	await dialog.getByRole('combobox', { name: 'tone' }).click();
	await page.getByRole('option', { name: 'short', exact: true }).click();
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(box).toHaveValue('Summarize this for Test User in short');
	// Saving hands focus back to the message box, caret at the end.
	await expect(box).toBeFocused();

	await page.keyboard.press('End');
	await box.pressSequentially(' @lla');
	await page.getByRole('option', { name: /Llama/ }).click();
	await expect(page.getByText('Talking to')).toContainText('Llama');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	const body = chat.seen.completions[0];
	expect(body.model).toBe('llama');
	expect(body.files).toEqual([expect.objectContaining({ id: 'kb1', type: 'collection' })]);
	expect(body.user_message.content.trim()).toBe('Summarize this for Test User in short');
});

test('tools and web search from the integrations menu go with the request', async ({ page }) => {
	const chat = await mockChat(page, { user: { role: 'admin', features: { enable_web_search: true } } });
	await mockExtras(page);
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('button', { name: 'Tools' }).click();
	await page.getByRole('switch', { name: 'Web search' }).click();
	await page.getByRole('switch', { name: 'Calculator' }).click();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('button', { name: 'Web search (on)' })).toBeVisible();
	await page.getByRole('textbox', { name: 'Message' }).fill('What is new?');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0]).toMatchObject({ tool_ids: ['calc'], features: { web_search: true } });
});

test('a youtube link from /watch is attached to the new chat', async ({ page }) => {
	await mockChat(page);
	const seen = await mockExtras(page);
	await page.goto('/?youtube=dQw4w9WgXcQ');
	await expect(page.getByTestId('input-file')).toBeVisible();
	expect(seen.urls).toEqual(['https://www.youtube.com/watch?v=dQw4w9WgXcQ']);
});

test.describe('on a touch screen', () => {
	test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

	test('+ holds the tools; what is switched on there goes with the message and shows on its badge (LAY-9)', async ({
		page
	}) => {
		const chat = await mockChat(page, { user: { role: 'admin', features: { enable_web_search: true } } });
		await mockExtras(page);
		await page.goto('/');
		await chat.socket.connected;
		const plus = page.getByRole('button', { name: /^Add to message/ });
		await expect(plus).toHaveAccessibleName('Add to message');
		await plus.tap();
		const sheet = page.getByRole('dialog', { name: 'Add to message' });
		await sheet.getByText('Web search').tap();
		await sheet.getByRole('button', { name: 'Tools: none on' }).tap();
		await page.getByRole('switch', { name: 'Calculator' }).tap();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu')).toHaveCount(0);
		await expect(sheet.getByRole('button', { name: 'Tools: 1 on' })).toBeVisible();
		await sheet.getByRole('button', { name: 'Close' }).tap();
		await expect(sheet).toHaveCount(0);
		await expect(plus).toHaveAccessibleName('Add to message, 2 tools on');
		await expect(plus).toBeFocused();
		await page.getByRole('textbox', { name: 'Message' }).fill('look it up');
		await page.getByRole('button', { name: 'Send message' }).tap();
		await expect.poll(() => chat.seen.completions.length).toBe(1);
		expect(chat.seen.completions[0]).toMatchObject({ tool_ids: ['calc'], features: { web_search: true } });
	});

	test('Enter is a new line and the Send button sends (#947)', async ({ page }) => {
		const chat = await mockChat(page);
		await page.goto('/');
		await chat.socket.connected;
		const box = page.getByRole('textbox', { name: 'Message' });
		await box.fill('first line');
		await box.press('Enter');
		await box.pressSequentially('second line');
		await expect(box).toHaveValue('first line\nsecond line');
		expect(chat.seen.completions).toHaveLength(0);
		await page.getByRole('button', { name: 'Send message' }).click();
		await expect.poll(() => chat.seen.completions.length).toBe(1);
		expect(chat.seen.completions[0].user_message.content).toBe('first line\nsecond line');
	});
});

test('/ picks a skill as a chip, and the message goes with its tag in front', async ({ page }) => {
	const chat = await mockChat(page);
	await mockExtras(page);
	await page.goto('/');
	await chat.socket.connected;
	const box = page.getByRole('textbox', { name: 'Message' });
	await expect(box).toHaveAttribute('placeholder', /Type \/ for skills/);
	await box.pressSequentially('/');
	// Only enabled skills are offered.
	await expect(page.getByRole('option')).toHaveCount(1);
	await page.getByRole('option', { name: /code-review/ }).click();
	await expect(page.getByTestId('input-skill')).toContainText('Code Review');
	await expect(box).toHaveValue('');
	await box.pressSequentially('check this diff');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0].user_message.content).toBe('</code-review|Code Review> check this diff');
	await expect(page.getByTestId('input-skill')).toHaveCount(0);
	// The sent message shows the skill as a label, never the tag.
	const sent = page.getByTestId('user-message').last();
	await expect(sent.getByTestId('message-skill')).toHaveText('Code Review');
	await expect(sent).not.toContainText('</code-review');
});
