import { json, MODELS, mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

test('a new chat: greeting and suggestions, send, stream, and the URL becomes the saved chat', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	await expect(page.getByRole('heading', { level: 1, name: /^Welcome, / })).toBeVisible();
	// The model is named under the box, its description in the picker's row.
	await page.getByRole('button', { name: 'Model: Qwen' }).click();
	await expect(page.getByRole('option', { name: /Qwen.*fast.*model/ })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('button', { name: /Tell me/ })).toBeVisible();

	const box = page.getByRole('textbox', { name: 'Message' });
	await box.fill('Hello there');
	await box.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	const body = chat.seen.completions[0];
	expect('chat_id' in body).toBe(false);
	expect(body).toMatchObject({
		model: 'qwen',
		stream: true,
		user_message: { role: 'user', content: 'Hello there' },
		background_tasks: { title_generation: true }
	});
	expect(body.session_id).toBeTruthy();
	await expect(page.getByTestId('user-message')).toContainText('Hello there');
	await expect(page).toHaveURL(/\/c\/new1$/);
	await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

	await chat.stream('Hi! **How** can I help?');
	const reply = page.getByTestId('response-message');
	await expect(reply).toContainText('Hi! How can I help?');
	await expect(reply.locator('strong')).toHaveText('How');
	await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
	// The chat was not reloaded when its URL changed.
	await expect(page.getByTestId('user-message')).toHaveCount(1);

	chat.event('chat:title', 'Greetings');
	await expect(page).toHaveTitle(/^Greetings/);
});

test('a follow-up in a saved chat sends its id and no title request; stop ends the reply', async ({ page }) => {
	const chat = await mockChat(page, {
		chats: [
			savedChat('c1', 'Old chat', [
				{ id: 'u1', role: 'user', content: 'First question' },
				{ id: 'a1', role: 'assistant', content: 'First answer', model: 'qwen', done: true }
			])
		]
	});
	await page.goto('/c/c1');
	await chat.socket.connected;
	await expect(page.getByTestId('response-message')).toContainText('First answer');
	await page.getByRole('textbox', { name: 'Message' }).fill('Second');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0]).toMatchObject({
		chat_id: 'c1',
		parent_id: 'a1',
		background_tasks: { follow_up_generation: true }
	});
	expect(chat.seen.completions[0].background_tasks.title_generation).toBeUndefined();
	await page.getByRole('button', { name: 'Stop' }).click();
	await expect.poll(() => chat.seen.stops.some((u) => u.includes('/api/tasks/chat/c1/stop'))).toBe(true);
	await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
});

test('regenerate makes a second version, and the arrows move between them', async ({ page }) => {
	const chat = await mockChat(page, {
		chats: [
			savedChat('c1', 'Chat', [
				{ id: 'u1', role: 'user', content: 'Q' },
				{ id: 'a1', role: 'assistant', content: 'Version one', model: 'qwen', done: true }
			])
		]
	});
	await page.goto('/c/c1');
	await chat.socket.connected;
	await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	await chat.stream('Version two');
	await expect(page.getByTestId('response-message')).toContainText('Version two');
	await expect(page.getByLabel('Versions')).toContainText('2/2');
	await page.getByRole('button', { name: 'Previous version' }).click();
	await expect(page.getByTestId('response-message')).toContainText('Version one');
	await expect.poll(() => chat.seen.updates.length).toBeGreaterThan(0);
});

test('an error from the model shows on the reply', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('textbox', { name: 'Message' }).fill('x');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	chat.event('chat:completion', { error: { detail: 'Model is overloaded' } });
	await expect(page.getByRole('alert').filter({ hasText: 'Model is overloaded' })).toBeVisible();
});

test('a send that cannot reach the server fails the reply and stops generating (#240)', async ({ page }) => {
	const chat = await mockChat(page);
	await page.route('**/api/chat/completions', (route) => route.abort('failed'));
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('textbox', { name: 'Message' }).fill('anyone there?');
	await page.keyboard.press('Enter');
	await expect(page.getByTestId('user-message')).toContainText('anyone there?');
	await expect(page.getByTestId('response-message').getByRole('alert')).toContainText('Could not reach the server');
	await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
});

test('status, sources and follow-ups arrive with the reply', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('textbox', { name: 'Message' }).fill('search it');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	chat.event('status', { description: 'Searching the web', done: false });
	await expect(page.getByText('Searching the web')).toBeVisible();
	chat.event('source', { source: { name: 'Example', url: 'https://example.com/a' }, document: ['text'] });
	await chat.stream('It is 42 [1].');
	await expect(page.getByRole('button', { name: 'View source: Example' })).toBeVisible();
	await page.getByRole('button', { name: '1 Source' }).click();
	await page
		.getByLabel('Sources')
		.getByRole('button', { name: /Example/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Citation' })).toContainText('text');
	await page.keyboard.press('Escape');
	chat.event('chat:message:follow_ups', { follow_ups: ['Why 42?'] });
	await page.getByRole('button', { name: 'Why 42?' }).click();
	// S3-D5: a follow-up fills the message box, focused, instead of sending at once.
	await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Why 42?');
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(2);
	expect(chat.seen.completions[1].user_message.content).toBe('Why 42?');
});

test('two models answer side by side', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	// Add another model opens the new model's list at once (#944).
	await page.getByRole('button', { name: 'Model: Qwen' }).click();
	await page.getByRole('option', { name: 'Add another model' }).click();
	await page.getByRole('option', { name: 'Llama' }).click();
	await expect(page.getByRole('button', { name: 'Model: 2 models' })).toBeVisible();
	await page.getByRole('textbox', { name: 'Message' }).fill('Compare');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	const body = chat.seen.completions[0];
	expect(body.message_ids.map((m: any) => [m.model_id, m.modelIdx])).toEqual([
		['qwen', 0],
		['llama', 1]
	]);
	for (const [i, t] of body.message_ids.entries()) {
		chat.socket.emit('events', {
			chat_id: 'new1',
			message_id: t.message_id,
			data: { type: 'chat:completion', data: { choices: [{ delta: { content: `Answer ${i}` } }], done: true } }
		});
	}
	const cols = page.getByTestId('multi-response').getByTestId('response-message');
	await expect(cols).toHaveCount(2);
	await expect(cols.nth(1)).toContainText('Answer 1');
});

test('a message sent while replying is queued and goes when the reply ends', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	const box = page.getByRole('textbox', { name: 'Message' });
	await box.fill('one');
	await box.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	await box.fill('two');
	await box.press('Enter');
	await expect(page.getByLabel('Queued messages')).toContainText('two');
	await chat.stream('done');
	await expect.poll(() => chat.seen.completions.length).toBe(2);
	expect(chat.seen.completions[1].user_message.content).toBe('two');
});

test('a server confirmation is answered through the socket', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('textbox', { name: 'Message' }).fill('do it');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	const body = chat.seen.completions[0];
	const answer = chat.socket.emitWithAck('events', {
		chat_id: 'new1',
		message_id: body.id,
		data: { type: 'confirmation', data: { title: 'Run tool?', message: 'It will send an email.' } }
	});
	await expect(page.getByRole('dialog', { name: 'Run tool?' })).toBeVisible();
	await page.getByRole('button', { name: 'Confirm' }).click();
	expect(await answer).toBe(true);
});

test("a reply's steps show inline between its texts, and a new step appears as it runs", async ({ page }) => {
	const output = [
		{
			type: 'reasoning',
			id: 'r1',
			status: 'completed',
			duration: 2,
			content: [{ type: 'output_text', text: 'Plan.' }]
		},
		{ type: 'message', id: 'm1', role: 'assistant', content: [{ type: 'output_text', text: 'Let me check.' }] },
		{
			type: 'function_call',
			id: 'c1',
			call_id: 'c1',
			name: 'bash',
			arguments: JSON.stringify({ command: 'ls /workspace' }),
			status: 'completed'
		},
		{
			type: 'function_call_output',
			call_id: 'c1',
			output: [{ type: 'input_text', text: JSON.stringify({ returncode: 0, stdout: 'notes.txt\n', stderr: '' }) }]
		},
		{ type: 'message', id: 'm2', role: 'assistant', content: [{ type: 'output_text', text: 'One file.' }] }
	];
	const chat = await mockChat(page, {
		chats: [
			savedChat('c1', 'Steps chat', [
				{ id: 'u1', role: 'user', content: 'What is there?' },
				{ id: 'a1', role: 'assistant', content: 'Let me check.\nOne file.', model: 'qwen', done: true, output }
			])
		]
	});
	await page.goto('/c/c1');
	await chat.socket.connected;
	const reply = page.getByTestId('response-message');
	await expect(reply.getByTestId('reply-step')).toHaveText([/Thought\s*2 s/, /ls \/workspace/]);
	await reply.getByRole('button', { name: /ls \/workspace/ }).click();
	await expect(reply).toContainText('Exit code 0');
	await expect(reply).toContainText('notes.txt');

	// The next turn: the reply's output arrives over the socket while it runs.
	await page.getByRole('textbox', { name: 'Message' }).fill('And now?');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	const running = [
		output[1],
		{
			type: 'function_call',
			id: 'c2',
			call_id: 'c2',
			name: 'bash',
			arguments: '{"command":"wc -l notes.txt"}',
			status: 'in_progress'
		}
	];
	chat.event('chat:completion', { output: running });
	const live = page.getByTestId('response-message').last();
	await expect(live.getByTestId('reply-step')).toHaveAttribute('data-status', 'running');
	await expect(live.getByTestId('reply-step')).toContainText('wc -l notes.txt');
	// The reply's spinner sits below it while it runs, showing what it is doing.
	await expect(live.getByTestId('reply-orb')).toHaveAttribute('data-activity', 'command');
	chat.event('chat:completion', {
		output: [
			...running.slice(0, 1),
			{ ...running[1], status: 'completed' },
			{
				type: 'function_call_output',
				call_id: 'c2',
				output: [{ type: 'input_text', text: JSON.stringify({ returncode: 0, stdout: '3 notes.txt\n', stderr: '' }) }]
			}
		],
		done: true
	});
	await expect(live.getByTestId('reply-step')).toHaveAttribute('data-status', 'done');
	await expect(live.getByTestId('reply-orb')).toHaveCount(0);
});

test('a missing chat says so in place and keeps its address (#953)', async ({ page }) => {
	await mockChat(page);
	await page.goto('/c/nope');
	await expect(page.getByRole('heading', { name: 'This chat no longer exists.' })).toBeVisible();
	await expect(page).toHaveURL(/\/c\/nope$/);
	await expect(page).toHaveTitle('Chat not found · local-llm');
});

test('a temporary chat sends the whole conversation and asks for no title', async ({ page }) => {
	const chat = await mockChat(page, { user: { role: 'admin' } });
	await page.route('**/api/chat/completions', async (route) => {
		chat.seen.completions.push(route.request().postDataJSON());
		return json(route, { status: true, task_id: 't1' });
	});
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('button', { name: 'Temporary chat' }).click();
	await expect(page.getByText(/won't appear in history/)).toBeVisible();
	await page.getByRole('textbox', { name: 'Message' }).fill('secret');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0].chat_id).toMatch(/^temporary:/);
	expect(chat.seen.completions[0].messages).toEqual([{ role: 'user', content: 'secret' }]);
	await expect(page).toHaveURL(/localhost:5174\/$/);
});

// docs/history/bug-review-2026-09-27.md H2: switching chats in place (no reload) used
// to keep the first chat's models, so the next message went to the wrong one.
test("switching to another saved chat uses that chat's own models", async ({ page }) => {
	await page.context().addInitScript(() => window.localStorage.setItem('sidebar', 'true'));
	const llama = savedChat('c2', 'Llama chat', [
		{ id: 'u2', role: 'user', content: 'Q2' },
		{ id: 'a2', role: 'assistant', content: 'From llama', model: 'llama', done: true }
	]);
	llama.chat.models = ['llama'];
	const chat = await mockChat(page, {
		chats: [
			savedChat('c1', 'Qwen chat', [
				{ id: 'u1', role: 'user', content: 'Q1' },
				{ id: 'a1', role: 'assistant', content: 'From qwen', model: 'qwen', done: true }
			]),
			llama
		]
	});
	await page.goto('/c/c1');
	await chat.socket.connected;
	await expect(page.getByTestId('response-message')).toContainText('From qwen');

	await page.getByTestId('chat-item').filter({ hasText: 'Llama chat' }).getByRole('link').click();
	await expect(page).toHaveURL(/\/c\/c2$/);
	await expect(page.getByTestId('response-message')).toContainText('From llama');

	await page.getByRole('textbox', { name: 'Message' }).fill('Next');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0]).toMatchObject({ chat_id: 'c2', model: 'llama' });
});

test('the message box waits while a chat loads, so nothing is sent onto the previous one', async ({ page }) => {
	const chat = await mockChat(page, {
		chats: [
			savedChat('c1', 'Slow', [
				{ id: 'u', role: 'user', content: 'Hi' },
				{ id: 'a', role: 'assistant', model: 'qwen', content: 'Hello there', done: true }
			])
		]
	});
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/api/v1/chats/c1', async (route) => {
		await gate;
		return route.fallback();
	});
	await page.goto('/c/c1');
	await chat.socket.connected;
	const box = page.getByRole('textbox', { name: 'Message' });
	await expect(box).toBeDisabled();
	release();
	await expect(page.getByText('Hello there')).toBeVisible();
	await expect(box).toBeEnabled();
});

test('a dropped connection is announced, and so is getting it back', async ({ page }) => {
	const chat = await mockChat(page);
	await page.goto('/');
	await chat.socket.connected;
	chat.socket.drop();
	await expect(page.getByText("Can't reach the server. Reconnecting…")).toBeVisible({ timeout: 10_000 });
	chat.socket.restore();
	await expect(page.getByText('Reconnected')).toBeVisible({ timeout: 15_000 });
	await expect(page.getByText("Can't reach the server. Reconnecting…")).toHaveCount(0);
});

test('a request refused because the session expired signs out and says so', async ({ page }) => {
	const chat = await mockChat(page);
	let expired = false;
	await page.route('**/api/v1/auths/', (route) =>
		expired
			? route.fulfill({ status: 401, contentType: 'application/json', body: '{"detail":"Not authenticated"}' })
			: route.fallback()
	);
	await page.route('**/api/chat/completions', (route) => {
		expired = true;
		return route.fulfill({ status: 401, contentType: 'application/json', body: '{"detail":"Not authenticated"}' });
	});
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('textbox', { name: 'Message' }).fill('Hi');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/auth\?redirect=.*&reason=expired$/);
	await expect(page.getByRole('alert')).toHaveText('Your session expired. Sign in to continue where you left off.');
});

test('a draft sent into an expired session is back after signing in (#1061)', async ({ page }) => {
	const chat = await mockChat(page, { user: { features: { auth: true, enable_login_form: true } } });
	let expired = false;
	await page.route('**/api/v1/auths/', (route) =>
		expired
			? route.fulfill({ status: 401, contentType: 'application/json', body: '{"detail":"Not authenticated"}' })
			: route.fallback()
	);
	await page.route('**/api/v1/auths/signin', (route) => {
		expired = false;
		return json(route, { id: 'u1', email: 'u@example.com', name: 'Test User', role: 'user', token: 'signed-in-token' });
	});
	await page.route('**/api/chat/completions', (route) => {
		expired = true;
		return route.fulfill({ status: 401, contentType: 'application/json', body: '{"detail":"Not authenticated"}' });
	});
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('textbox', { name: 'Message' }).fill('The draft I was writing');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/auth\?redirect=.*&reason=expired$/);
	await page.getByLabel('Email').fill('user@example.com');
	await page.getByLabel('Password', { exact: true }).fill('hunter2');
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('The draft I was writing');
});

test('a message sent the moment the box appears waits for the model list, then goes (#373)', async ({ page }) => {
	const chat = await mockChat(page);
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/api/models*', async (route) => {
		await held;
		return json(route, { data: MODELS });
	});
	await page.goto('/?models=llama');
	await chat.socket.connected;
	const box = page.getByRole('textbox', { name: 'Message' });
	await expect(box).toBeFocused();

	await page.keyboard.type('Hello there');
	await page.keyboard.press('Enter');
	await expect(box).toHaveValue('Hello there');
	// The box says the send is waiting (#659).
	const waiting = page.getByRole('status').filter({ hasText: 'Sends when the models load' });
	await expect(waiting).toBeVisible();
	// Typed after Enter while it waits: it goes too, as the box is what is sent.
	await page.keyboard.type(', and more');
	expect(chat.seen.completions).toHaveLength(0);

	release();
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0]).toMatchObject({
		model: 'llama',
		user_message: { content: 'Hello there, and more' }
	});
	await expect(box).toHaveValue('');
	await expect(waiting).toHaveCount(0);
	await expect(page.getByText('Model not selected')).toHaveCount(0);
});

test('a send waiting for the model list can be called off (#659)', async ({ page }) => {
	const chat = await mockChat(page);
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/api/models*', async (route) => {
		await held;
		return json(route, { data: MODELS });
	});
	await page.goto('/?models=llama');
	await chat.socket.connected;
	const box = page.getByRole('textbox', { name: 'Message' });
	await page.keyboard.type('not yet');
	await page.keyboard.press('Enter');

	await page.getByRole('button', { name: "Don't send when the models load" }).click();
	await expect(page.getByText('Sends when the models load')).toHaveCount(0);
	release();
	await expect(page.getByRole('button', { name: 'Model: Llama' })).toBeVisible();
	await expect(box).toHaveValue('not yet');
	// Sent now, the box goes whole and as the only request: had the called-off
	// send gone once the models loaded, it would have gone first, without " now".
	await box.press('End');
	await page.keyboard.type(' now');
	await page.keyboard.press('Enter');
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0]).toMatchObject({ model: 'llama', user_message: { content: 'not yet now' } });
	await expect(box).toHaveValue('');
	expect(chat.seen.completions).toHaveLength(1);
});

test("`?q=` goes with the model's default tools (#659)", async ({ page }) => {
	const chat = await mockChat(page);
	const withTool = MODELS.map((m) => (m.id === 'llama' ? { ...m, info: { meta: { toolIds: ['calc'] } } } : m));
	await page.route('**/api/models*', (route) => json(route, { data: withTool }));
	await page.route(/\/api\/v1\/tools\/(\?|$)/, (route) => json(route, [{ id: 'calc', name: 'Calculator', meta: {} }]));
	await page.goto('/?models=llama&q=What%20is%202%2B2%3F');

	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0]).toMatchObject({
		model: 'llama',
		tool_ids: ['calc'],
		user_message: { content: 'What is 2+2?' }
	});
	await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
});

test('a send waiting for the model list is dropped when another chat is opened (#373)', async ({ page }) => {
	await page.context().addInitScript(() => window.localStorage.setItem('sidebar', 'true'));
	const chat = await mockChat(page, {
		chats: [
			savedChat('c2', 'Other chat', [
				{ id: 'u1', role: 'user', content: 'Q' },
				{ id: 'a1', role: 'assistant', content: 'A', model: 'qwen', done: true }
			])
		]
	});
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/api/models*', async (route) => {
		await held;
		return json(route, { data: MODELS });
	});
	await page.goto('/?models=llama');
	await chat.socket.connected;
	await page.keyboard.type('meant for a new chat');
	await page.keyboard.press('Enter');

	await page.getByTestId('chat-item').filter({ hasText: 'Other chat' }).getByRole('link').click();
	await expect(page).toHaveURL(/\/c\/c2$/);
	// The other chat is on screen (the URL changes before the page does).
	await expect(page.getByTestId('user-message')).toContainText('Q');
	release();
	await expect(page.getByTestId('response-message')).toContainText('A');
	await page.waitForTimeout(500);
	expect(chat.seen.completions).toHaveLength(0);
});

test("a send waiting for the model list goes with the model's default tools, even when the tools load last (#373)", async ({
	page
}) => {
	const chat = await mockChat(page);
	const withTool = MODELS.map((m) => (m.id === 'llama' ? { ...m, info: { meta: { toolIds: ['calc'] } } } : m));
	let releaseModels = () => {};
	let releaseTools = () => {};
	const modelsHeld = new Promise<void>((resolve) => (releaseModels = resolve));
	const toolsHeld = new Promise<void>((resolve) => (releaseTools = resolve));
	await page.route('**/api/models*', async (route) => {
		await modelsHeld;
		return json(route, { data: withTool });
	});
	await page.route(/\/api\/v1\/tools\/(\?|$)/, async (route) => {
		await toolsHeld;
		return json(route, [{ id: 'calc', name: 'Calculator', meta: {} }]);
	});
	await page.goto('/?models=llama');
	await chat.socket.connected;
	await page.keyboard.type('What is 2+2?');
	await page.keyboard.press('Enter');

	releaseModels();
	await page.waitForTimeout(500);
	expect(chat.seen.completions).toHaveLength(0);
	releaseTools();
	await expect.poll(() => chat.seen.completions.length).toBe(1);
	expect(chat.seen.completions[0]).toMatchObject({ model: 'llama', tool_ids: ['calc'] });
});

test('the model picker chooses by keyboard, and Make default saves the selection (#943, #944)', async ({ page }) => {
	const chat = await mockChat(page);
	const saved: unknown[] = [];
	await page.route('**/api/v1/users/user/settings/update', (route) => {
		saved.push(route.request().postDataJSON());
		return json(route, route.request().postDataJSON());
	});
	await page.goto('/');
	await chat.socket.connected;
	await page.getByRole('button', { name: 'Model: Qwen' }).click();
	await page.keyboard.type('lla');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	// Enter chose and closed the list; focus is back on the picker (NAV-4).
	await expect(page.getByRole('button', { name: 'Model: Llama' })).toBeFocused();
	await page.keyboard.press('Escape');
	await page.getByRole('textbox', { name: 'Message' }).focus();
	await page.keyboard.press('Control+Shift+M');
	await expect(page.getByRole('combobox', { name: 'Search models' })).toBeFocused();
	await page.getByRole('option', { name: /Make default/ }).click();
	await expect.poll(() => saved.length).toBe(1);
	expect(saved[0]).toMatchObject({ ui: { models: ['llama'] } });
	await expect(page.getByText('Default model saved')).toBeVisible();
});

test('a long chat scrolls only its messages, never the page past its end', async ({ page }) => {
	const messages = Array.from({ length: 10 }, (_, i) => [
		{ id: `u${i}`, role: 'user', content: `Question ${i}` },
		{
			id: `a${i}`,
			role: 'assistant',
			content: `Answer ${i}\n\n${'A long paragraph. '.repeat(80)}\n\n\`\`\`python\nprint(${i})\n\`\`\``,
			model: 'qwen',
			done: true
		}
	]).flat();
	// Runnable code blocks (the sandbox engine, as in code-run.spec.ts) carry an sr-only status line.
	await mockChat(page, {
		chats: [savedChat('long', 'Long chat', messages)],
		user: {
			features: { enable_code_execution: true, enable_code_interpreter: true },
			config: { code: { engine: 'sandbox' } },
			featurePermissions: { code_interpreter: true }
		}
	});
	await page.goto('/c/long');
	const list = page.getByTestId('chat-messages');
	await expect(page.getByTestId('response-message').last()).toContainText('Answer 9');
	const box = await list.boundingBox();
	if (!box) throw new Error('the message list has no box');
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 1000);
	// A code block's sr-only status (and a formula's hidden MathML) is absolutely placed: it must stay inside
	// the scroller, not stretch <main> so the page scrolls past the end of the chat.
	const main = await page.evaluate(() => {
		const el = document.querySelector('main');
		return el && { overflow: el.scrollHeight - el.clientHeight, top: el.scrollTop };
	});
	expect(main).toEqual({ overflow: 0, top: 0 });
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeInViewport();
});
