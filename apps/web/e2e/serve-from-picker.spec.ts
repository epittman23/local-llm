import type { Page } from '@playwright/test';
import { json, MODELS, mockChat } from './chat-helpers';
import { expect, test } from './test';

// Serving a local model from the chat's model picker (#1240, docs/plans/local-models-in-picker.md).
// The backend is mocked: the model list marks local models, and the switch and its readiness are faked.

const local = (id: string, name: string, profile: string, alias: string, served: boolean) => ({
	id,
	name,
	info: { id, base_model_id: alias },
	local: { profile, alias, served }
});

async function mockLocal(page: Page, { jobs = [] as string[], failStart = false, stopsWhileLoading = false } = {}) {
	let served = false;
	const seen = { switches: [] as unknown[], checks: 0 };
	await page.route('**/api/models*', (route) =>
		json(route, {
			data: [
				...MODELS,
				local('ling3-chat', 'Ling 3', 'ling3', 'ling-3.0-tiny', true),
				local('qwen4-chat', 'Qwen 4', 'qwen4', 'qwen4-35b-a3b', served)
			]
		})
	);
	await page.route('**/api/v1/benchmarks/serve/switch*', (route) => {
		if (route.request().method() === 'GET')
			return json(route, { current: { profile: 'ling3', model: 'ling-3.0-tiny' }, jobs, blocked: null });
		seen.switches.push(route.request().postDataJSON());
		if (failStart) return json(route, { detail: '[ERROR: llama-server not found at /nonexistent]' }, 400);
		return json(route, { started: true });
	});
	await page.route('**/api/v1/benchmarks/serve/check', (route) => {
		seen.checks += 1;
		if (stopsWhileLoading) return json(route, { running: false, profile: null, ready: false });
		// Loading on the first check, ready on the second.
		const ready = seen.checks >= 2;
		if (ready) served = true;
		return json(route, { running: true, profile: 'qwen4', ready, model: 'qwen4-35b-a3b', port: 8090 });
	});
	return seen;
}

const openPicker = (page: Page) =>
	page
		.getByRole('button', { name: /^Model: / })
		.first()
		.click();

test('a local model not served is listed under Local, and Serve now loads it and switches the chat', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 810 });
	await mockChat(page, { user: { role: 'admin' } });
	const seen = await mockLocal(page, { jobs: ['tests'] });
	await page.goto('/');
	await openPicker(page);

	await expect(page.getByRole('group', { name: 'Cloud' })).toBeVisible();
	const localGroup = page.getByRole('group', { name: 'Local' });
	await expect(localGroup.getByRole('option')).toHaveCount(2);
	const qwen4 = localGroup.getByRole('option', { name: /Qwen 4/ });
	await expect(qwen4).toContainText('Not being served');
	await qwen4.click();

	const dialog = page.getByRole('dialog', { name: 'This model is not being served. Serve it now?' });
	await expect(dialog).toContainText('Serving it stops ling-3.0-tiny, and any reply it is writing.');
	await expect(dialog).toContainText('The Tests run on ling-3.0-tiny will stop.');
	await expect(dialog.getByRole('link', { name: 'Open the Server page' })).toHaveAttribute(
		'href',
		'/benchmarks/serve?profile=qwen4'
	);
	await dialog.getByRole('button', { name: 'Serve now' }).click();
	await expect(dialog).toContainText('Loading Qwen 4.');

	await expect(dialog).toBeHidden({ timeout: 15_000 });
	await expect(page.getByRole('button', { name: 'Model: Qwen 4' })).toBeVisible();
	expect(seen.switches).toEqual([{ profile: 'qwen4', stop_jobs: ['tests'] }]);
	await openPicker(page);
	await expect(page.getByRole('option', { name: /Qwen 4/ })).not.toContainText('Not being served');
});

test('a served local model is chosen at once, with no dialog', async ({ page }) => {
	await mockChat(page, { user: { role: 'admin' } });
	await mockLocal(page);
	await page.goto('/');
	await openPicker(page);
	await page.getByRole('option', { name: /Ling 3/ }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Model: Ling 3' })).toBeVisible();
});

test('a refused start says so in the dialog, with the details and Try again (FBK-4)', async ({ page }) => {
	await mockChat(page, { user: { role: 'admin' } });
	await mockLocal(page, { failStart: true });
	await page.goto('/');
	await openPicker(page);
	await page.getByRole('option', { name: /Qwen 4/ }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: 'Serve now' }).click();
	await expect(dialog).toContainText('Qwen 4 could not be served. The server would not start it.');
	await dialog.getByText('Details').click();
	await expect(dialog).toContainText('llama-server not found');
	await dialog.getByRole('button', { name: 'Try again' }).click();
	await expect(dialog.getByRole('button', { name: 'Serve now' })).toBeVisible();
});

test('Cancel closes the dialog and gives focus back to the picker (NAV-4)', async ({ page }) => {
	await mockChat(page, { user: { role: 'admin' } });
	await mockLocal(page);
	await page.goto('/');
	await openPicker(page);
	await page.getByRole('option', { name: /Qwen 4/ }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('button', { name: /^Model: / }).first()).toBeFocused();
});

test('closed while loading, a failed load still reports itself, as a toast', async ({ page }) => {
	await mockChat(page, { user: { role: 'admin' } });
	await mockLocal(page, { stopsWhileLoading: true });
	await page.goto('/');
	await openPicker(page);
	await page.getByRole('option', { name: /Qwen 4/ }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: 'Serve now' }).click();
	await dialog.getByRole('button', { name: 'Keep chatting' }).click();
	await expect(dialog).toBeHidden();
	await expect(
		page.getByText('Qwen 4 could not be served. The server stopped while it loaded.', { exact: false })
	).toBeVisible({
		timeout: 15_000
	});
	await expect(page.getByRole('button', { name: 'Model: Qwen' })).toBeVisible();
});

test('someone who is not an admin is never offered a model that is not served (decision 2)', async ({ page }) => {
	await mockChat(page, { user: { role: 'user' } });
	await mockLocal(page);
	await page.goto('/');
	await openPicker(page);
	// The backend drops it for them already; the picker holds to that if a list ever carries one.
	await expect(page.getByRole('option', { name: /Ling 3/ })).toBeVisible();
	await expect(page.getByRole('option', { name: /Qwen 4/ })).toHaveCount(0);
	await expect(page.getByText('Not being served')).toHaveCount(0);
});

test('a switch that is blocked says why in place of Serve now, and keeps the Server page', async ({ page }) => {
	await mockChat(page, { user: { role: 'admin' } });
	await mockLocal(page);
	await page.route('**/api/v1/benchmarks/serve/switch*', (route) =>
		json(route, { current: null, jobs: [], blocked: 'Something is already answering on port 8090.' })
	);
	await page.goto('/');
	await openPicker(page);
	await page.getByRole('option', { name: /Qwen 4/ }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText("It can't be served from here");
	await expect(dialog.getByRole('button', { name: 'Serve now' })).toHaveCount(0);
	await expect(dialog.getByRole('link', { name: 'Open the Server page' })).toBeVisible();
});
