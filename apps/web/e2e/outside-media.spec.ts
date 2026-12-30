import type { Page } from '@playwright/test';
import { json, mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

// Nothing a reply, a note or a shared chat holds may contact another site until the person asks (CNT-9).
const H = 'https://evil.example';
const fence = '```';

/** Every request that leaves the app's own address; each is refused, so nothing really goes out. */
async function outsideRequests(page: Page) {
	const urls: string[] = [];
	await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => {
		urls.push(r.request().url());
		return r.abort();
	});
	return urls;
}
const chatWith = (content: string) => [
	savedChat('c1', 'Chat', [
		{ id: 'u1', role: 'user', content: 'hi' },
		{ id: 'a1', role: 'assistant', content, model: 'qwen', modelName: 'Qwen', done: true }
	])
];
/** Long enough for a request that should not happen to have been made: the media this replaces asked within it. */
const settle = (page: Page) => page.waitForTimeout(700);

const CASES: [name: string, content: string, url: string][] = [
	['an image', `![x](${H}/img?q=secret)`, `${H}/img?q=secret`],
	['a reference image', `![x][r]\n\n[r]: ${H}/ref`, `${H}/ref`],
	['an image in a link', `[![x](${H}/linked)](https://ok.example)`, `${H}/linked`],
	['an image in a table', `|a|\n|-|\n|![x](${H}/cell)|`, `${H}/cell`],
	['a protocol-relative image', '![x](//evil.example/rel)', 'http://evil.example/rel'],
	['a video', `<div><video>${H}/v.mp4</video></div>`, `${H}/v.mp4`],
	['an audio file', `<div><audio>${H}/a.mp3</audio></div>`, `${H}/a.mp3`],
	['a page', `<iframe src="${H}/frame"></iframe>`, `${H}/frame`],
	['a page hidden in an inline one', `<iframe src="da\tta:text/html,<img src=${H}/inner>"></iframe>`, `${H}/inner`],
	[
		'a YouTube video',
		'<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>',
		'https://www.youtube.com/embed/abcdefghijk'
	],
	[
		'a diagram with an image',
		`${fence}mermaid\nflowchart TD\n  A@{ img: "${H}/mm", label: "x", w: 60, h: 60 }\n  A --> B\n${fence}`,
		`${H}/mm`
	]
];
for (const [name, content, url] of CASES)
	test(`${name} in a reply is fetched only once asked for`, async ({ page }) => {
		const urls = await outsideRequests(page);
		await mockChat(page, { chats: chatWith(content) });
		await page.goto('/c/c1');
		const load = page.getByTestId('response-message').getByRole('button', { name: /^Load / });
		await expect(load).toBeVisible();
		await settle(page);
		expect(urls).toEqual([]);
		await load.click();
		await expect.poll(() => [...new Set(urls)]).toEqual([url]);
	});

// These hold mermaid to dropping or refusing an address, not our check (the
// `img:` case above does that): if a version starts drawing one, they fail.
for (const [name, code, outcome] of [
	['a label', `flowchart TD\n  A["<img src='${H}/label'>"] --> B`, 'drawn'],
	['its theme', `%%{init: {"themeCSS": ".node{background:url(${H}/css)}"}}%%\nflowchart TD\n  A --> B`, 'drawn'],
	['a style', `flowchart TD\n  A --> B\n  style A fill:url(${H}/fill)`, 'refused'],
	['a class', `flowchart TD\n  A --> B\n  classDef x background-image:url(${H}/class)\n  class A x`, 'refused']
])
	test(`a diagram fetches nothing through ${name}`, async ({ page }) => {
		const urls = await outsideRequests(page);
		await mockChat(page, { chats: chatWith(`${fence}mermaid\n${code}\n${fence}`) });
		await page.goto('/c/c1');
		const reply = page.getByTestId('response-message');
		await expect(
			outcome === 'drawn' ? reply.locator('svg[id^="mermaid-"]') : reply.getByText('Failed to render')
		).toBeVisible();
		await settle(page);
		expect(urls).toEqual([]);
	});

test('a reply still being written fetches nothing, and a changed address asks again', async ({ page }) => {
	const urls = await outsideRequests(page);
	const chat = await mockChat(page, { chats: chatWith('ok') });
	await page.goto('/c/c1');
	await chat.socket.connected;
	await page.locator('[contenteditable="true"], textarea').first().click();
	await page.keyboard.type('go');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	const body = chat.seen.completions[0];
	const write = (content: string) =>
		chat.socket.emit('events', {
			chat_id: body.chat_id,
			message_id: body.id,
			data: { type: 'chat:completion', data: { choices: [{ delta: { content } }] } }
		});
	const load = page
		.getByTestId('response-message')
		.last()
		.getByRole('button', { name: 'Load image from evil.example' });
	write(`![x](${H}/one) `);
	await load.click();
	await expect.poll(() => [...new Set(urls)]).toEqual([`${H}/one`]);
	write(`![x](${H}/two)`);
	await expect(load).toBeVisible();
	await settle(page);
	expect([...new Set(urls)]).toEqual([`${H}/one`]);
});

test('a note fetches its outside image only once asked for, typing in it included', async ({ page }) => {
	const urls = await outsideRequests(page);
	await mockChat(page, { user: { features: { enable_notes: true } } });
	const note = {
		id: 'n1',
		title: 'T',
		user_id: 'u1',
		user: { name: 'Test User' },
		write_access: true,
		is_pinned: false,
		updated_at: Date.now() * 1_000_000,
		access_grants: [],
		data: { content: { json: null, html: '', md: `hello\n\n![x](${H}/note)\n\nend` } }
	};
	const updates: { data: { content: { md: string } } }[] = [];
	await page.route('**/api/v1/notes/**', (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path.endsWith('/update')) updates.push(route.request().postDataJSON());
		if (path.endsWith('/update') || path.endsWith('/n1')) return json(route, note);
		return json(route, path.endsWith('/search') ? { items: [note], total: 1 } : []);
	});
	await page.goto('/notes/n1');
	const editor = page.locator('.ProseMirror');
	const load = editor.getByRole('button', { name: 'Load image from evil.example' });
	await expect(load).toBeVisible();
	await editor.getByText('hello').click();
	await page.keyboard.type('typed ');
	await expect.poll(() => updates.length).toBeGreaterThan(0);
	expect(updates.at(-1)?.data.content.md).toContain(`![x](${H}/note)`);
	await settle(page);
	expect(urls).toEqual([]);
	const saves = updates.length;
	await load.click();
	await expect.poll(() => [...new Set(urls)]).toEqual([`${H}/note`]);
	await page.waitForTimeout(1500);
	expect(updates).toHaveLength(saves);
});

test('a shared chat fetches nothing outside until asked', async ({ page }) => {
	const urls = await outsideRequests(page);
	await mockChat(page, {});
	await page.route('**/api/v1/chats/share/x', (route) =>
		json(route, {
			id: 'c',
			chat: {
				title: 'Shared',
				timestamp: 1700000000000,
				models: ['q'],
				history: {
					currentId: 'm1',
					messages: {
						m1: {
							id: 'm1',
							parentId: null,
							childrenIds: [],
							role: 'assistant',
							model: 'q',
							content: `![x](${H}/shared)`
						}
					}
				}
			}
		})
	);
	await page.goto('/s/x');
	const load = page.getByRole('button', { name: 'Load image from evil.example' });
	await expect(load).toBeVisible();
	await settle(page);
	expect(urls).toEqual([]);
	await load.click();
	await expect.poll(() => [...new Set(urls)]).toEqual([`${H}/shared`]);
});
