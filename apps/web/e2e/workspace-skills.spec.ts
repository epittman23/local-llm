import type { Page } from '@playwright/test';
import { expectAccessible } from './accessibility';
import { expect, test } from './test';
import { mockWorkspaceBackend } from './workspace-helpers';

type Skill = {
	id: string;
	name: string;
	description: string;
	content: string;
	is_active: boolean;
	write_access: boolean;
	created_at: number;
	updated_at: number;
	access_grants: unknown[];
	user: { name: string; email: string };
};
const skill = (n: number, o: Partial<Skill> = {}): Skill => ({
	id: `skill-${n}`,
	name: `Skill ${n}`,
	description: `Does thing ${n}`,
	content: `Instructions ${n}`,
	is_active: true,
	write_access: true,
	created_at: 1700000000,
	updated_at: 1700000000 + n,
	access_grants: [],
	user: { name: 'test user', email: 'u@example.com' },
	...o
});

type Call = { method: string; path: string; search: string; body: any };

async function mockSkillsApi(page: Page, initial: Skill[]) {
	const state = { skills: [...initial] };
	const calls: Call[] = [];
	await page.route('**/api/v1/skills/**', async (route) => {
		const req = route.request();
		const url = new URL(req.url());
		const path = url.pathname.replace('/api/v1/skills', '');
		let body: any = null;
		try {
			body = req.postDataJSON();
		} catch {
			/* no body */
		}
		calls.push({ method: req.method(), path, search: url.search, body });
		const json = (d: unknown, status = 200) =>
			route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(d) });
		if (path === '/list') {
			const q = (url.searchParams.get('query') ?? '').toLowerCase();
			const items = state.skills.filter((s) => s.name.toLowerCase().includes(q));
			return json({ items, total: items.length });
		}
		if (path === '/upload') {
			const form = req.postData() ?? '';
			if (/name="confirm"\r\n\r\nfalse/.test(form)) {
				return json({
					skills: [
						{
							id: 'skill-1',
							name: 'Skill 1',
							description: '',
							files: 2,
							size: 2048,
							exists: true,
							can_replace: true,
							reason: null
						},
						{
							id: 'fresh',
							name: 'Fresh',
							description: '',
							files: 1,
							size: 100,
							exists: false,
							can_replace: false,
							reason: null
						}
					]
				});
			}
			return json({ created: ['fresh'], replaced: ['skill-1'], skipped: [] });
		}
		if (path === '/create') {
			const created = skill(state.skills.length + 1, body);
			state.skills.unshift(created);
			return json(created);
		}
		const m = path.match(/^\/id\/([^/]+)(\/.*)?$/);
		if (m) {
			const found = state.skills.find((s) => s.id === m[1]);
			if (!found) return json({ detail: 'Not found' }, 404);
			const rest = m[2] ?? '';
			if (rest === '') return json(found);
			if (rest === '/toggle') return json({ ...found, is_active: !found.is_active });
			if (rest === '/delete') {
				state.skills = state.skills.filter((s) => s.id !== found.id);
				return json(true);
			}
			if (rest === '/files')
				return json([
					{ path: 'scripts/run.py', size: 12595, sha256: 'x', updated_at: 1700000000 },
					{ path: 'notes.md', size: 300, sha256: 'y', updated_at: 1700000000 }
				]);
			if (rest === '/update') return json({ ...found, ...body });
			// Stored and answered with the item, as the backend does: the dialog shows the reply's grants (#676).
			if (rest === '/access/update') return json(Object.assign(found, body));
		}
		return json({});
	});
	return { calls, state };
}

test.describe('workspace skills', () => {
	test('lists skills, searches server-side, and marks inactive / read-only ones', async ({ page }) => {
		await mockWorkspaceBackend(page);
		const { calls } = await mockSkillsApi(page, [
			skill(1),
			skill(2, { is_active: false }),
			skill(3, { write_access: false })
		]);
		await page.goto('/workspace/skills');
		await expect(page.getByText('Skill 1', { exact: true })).toBeVisible();
		await expect(page.getByText('Does thing 2')).toBeVisible();
		await expect(page.getByText('Off', { exact: true })).toHaveCount(1);
		await expect(page.getByText('Read only', { exact: true })).toHaveCount(1);
		// A read-only skill has no row controls.
		await expect(page.getByRole('button', { name: 'Skill Menu', exact: true })).toHaveCount(2);

		await page.getByLabel('Search Skills').fill('3');
		await expect(page.getByText('Skill 1', { exact: true })).toHaveCount(0);
		expect(calls.some((c) => c.path === '/list' && c.search.includes('query=3'))).toBe(true);
	});

	test('the switch toggles and calls the API; delete confirms first', async ({ page }) => {
		await mockWorkspaceBackend(page);
		const { calls } = await mockSkillsApi(page, [skill(1), skill(2)]);
		await page.goto('/workspace/skills');
		await page.getByRole('switch', { name: 'Enable Skill 1' }).click();
		await expect.poll(() => calls.some((c) => c.path.endsWith('/toggle'))).toBe(true);

		await page.getByRole('button', { name: 'Skill Menu', exact: true }).first().click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		await expect(page.getByRole('alertdialog')).toContainText('Models that use it lose it.');
		await page.getByRole('alertdialog').getByRole('button', { name: 'Delete skill' }).click();
		await expect.poll(() => calls.some((c) => c.path.endsWith('/delete'))).toBe(true);
	});

	test('create: id follows the name, frontmatter fills a blank form, and it posts', async ({ page }) => {
		await mockWorkspaceBackend(page);
		const { calls } = await mockSkillsApi(page, []);
		await page.goto('/workspace/skills/create');

		await page
			.getByLabel('Skill Instructions')
			.fill('---\nname: code-review_guide\ndescription: Review carefully\n---\nBody');
		await expect(page.getByLabel('Skill Name')).toHaveValue('Code Review Guide');
		await expect(page.getByLabel('Skill Description')).toHaveValue('Review carefully');

		await page.getByLabel('Skill Name').fill('Weekly Report');
		await expect(page.getByLabel('Skill ID')).toHaveValue('weekly-report');

		await page.getByRole('button', { name: 'Create skill' }).click();
		await expect(page).toHaveURL(/\/workspace\/skills$/);
		expect(calls.find((c) => c.path === '/create')?.body).toMatchObject({
			id: 'weekly-report',
			name: 'Weekly Report',
			description: 'Review carefully',
			is_active: true,
			access_grants: []
		});
	});

	test('clone hands the skill to the create page pre-filled', async ({ page }) => {
		await mockWorkspaceBackend(page);
		await mockSkillsApi(page, [skill(1)]);
		await page.goto('/workspace/skills');
		await page.getByRole('button', { name: 'Skill Menu', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Clone' }).click();
		await expect(page).toHaveURL(/\/workspace\/skills\/create$/);
		await expect(page.getByLabel('Skill Name')).toHaveValue('Skill 1 (Clone)');
		await expect(page.getByLabel('Skill ID')).toHaveValue('skill-1_clone');
		await expect(page.getByLabel('Skill Instructions')).toHaveValue('Instructions 1');
	});

	test('import: a .md file opens the editor pre-filled; a .json file is created private', async ({ page }) => {
		await mockWorkspaceBackend(page);
		const { calls } = await mockSkillsApi(page, []);
		await page.goto('/workspace/skills');

		await page.getByRole('button', { name: 'Open create menu' }).click();
		const chooser = page.waitForEvent('filechooser');
		await page.getByRole('menuitem', { name: 'Import JSON' }).click();
		await (await chooser).setFiles({
			name: 'my-skill.json',
			mimeType: 'application/json',
			buffer: Buffer.from(
				JSON.stringify([
					{
						id: 'imp',
						name: 'Imported',
						content: 'c',
						access_grants: [{ principal_type: 'user', principal_id: '*', permission: 'write' }]
					}
				])
			)
		});
		await expect
			.poll(() => calls.find((c) => c.path === '/create')?.body)
			.toMatchObject({
				id: 'imp',
				name: 'Imported',
				access_grants: []
			});

		await page.getByRole('button', { name: 'Open create menu' }).click();
		const chooser2 = page.waitForEvent('filechooser');
		await page.getByRole('menuitem', { name: 'Import JSON' }).click();
		await (await chooser2).setFiles({
			name: 'SKILL.md',
			mimeType: 'text/markdown',
			buffer: Buffer.from('---\nname: from-file\ndescription: From a file\n---\nDo it.')
		});
		await expect(page).toHaveURL(/\/workspace\/skills\/create$/);
		await expect(page.getByLabel('Skill Name')).toHaveValue('From File');
		await expect(page.getByLabel('Skill ID')).toHaveValue('from-file');
	});

	test('edit: loads by ?id=, saves, and a read-only skill shows text with no Save', async ({ page }) => {
		await mockWorkspaceBackend(page);
		const { calls } = await mockSkillsApi(page, [skill(1), skill(2, { write_access: false })]);
		await page.goto('/workspace/skills/edit?id=skill-1');
		await expect(page.getByLabel('Skill Name')).toHaveValue('Skill 1');
		await expect(page.getByText('skill-1', { exact: true })).toBeVisible(); // id shown as text
		await page.getByLabel('Skill Instructions').fill('New instructions');
		await page.getByRole('button', { name: 'Save changes' }).click();
		await expect
			.poll(() => calls.find((c) => c.path === '/id/skill-1/update')?.body)
			.toMatchObject({
				id: 'skill-1',
				content: 'New instructions'
			});

		await page.goto('/workspace/skills/edit?id=skill-2');
		await expect(page.getByText('Read Only')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
		await expect(page.locator('pre')).toHaveText('Instructions 2');
	});

	test('Back with unsaved changes asks first; Keep editing stays, Discard changes leaves (#905, FRM-3)', async ({
		page
	}) => {
		await mockWorkspaceBackend(page);
		const { calls } = await mockSkillsApi(page, [skill(1)]);
		await page.goto('/workspace/skills/edit?id=skill-1');
		await page.getByLabel('Skill Instructions').fill('Half-written instructions');
		await page.getByRole('button', { name: 'Back' }).click();
		const ask = page.getByRole('alertdialog', { name: 'Discard changes?' });
		await expect(ask).toBeVisible();
		await ask.getByRole('button', { name: 'Keep editing' }).click();
		await expect(page).toHaveURL(/\/workspace\/skills\/edit\?id=skill-1$/);
		await expect(page.getByLabel('Skill Instructions')).toHaveValue('Half-written instructions');
		await page.getByRole('button', { name: 'Back' }).click();
		await ask.getByRole('button', { name: 'Discard changes' }).click();
		await expect(page).toHaveURL(/\/workspace\/skills$/);
		expect(calls.some((c) => c.path === '/id/skill-1/update')).toBe(false);
	});

	test('edit without an id returns to the list; an unknown one says it no longer exists', async ({ page }) => {
		await mockWorkspaceBackend(page);
		await mockSkillsApi(page, []);
		// The server's own words for a missing item (ERROR_MESSAGES.NOT_FOUND).
		await page.route('**/api/v1/skills/id/missing', (route) =>
			route.fulfill({ status: 401, json: { detail: "We could not find what you're looking for :/" } })
		);
		await page.goto('/workspace/skills/edit');
		await expect(page).toHaveURL(/\/workspace\/skills$/);
		await page.goto('/workspace/skills/edit?id=missing');
		await expect(page.getByRole('heading', { name: 'This skill no longer exists.' })).toBeVisible();
		await page.getByRole('link', { name: 'Skills', exact: true }).last().click();
		await expect(page).toHaveURL(/\/workspace\/skills$/);
	});

	test('upload skill: preview names the clash, Replace, import, toast; the editor lists the files', async ({
		page
	}) => {
		await mockWorkspaceBackend(page);
		const { calls } = await mockSkillsApi(page, [skill(1)]);
		await page.goto('/workspace/skills');

		await page.getByRole('button', { name: 'Open create menu' }).click();
		await page.getByRole('menuitem', { name: 'Upload skill' }).click();
		const dialog = page.getByRole('dialog', { name: 'Upload skill' });
		await expect(dialog).toContainText('500 files, 10 MiB a file and 50 MiB a skill');
		await dialog
			.getByLabel('Choose a .zip or .md file')
			.setInputFiles({ name: 'skills.zip', mimeType: 'application/zip', buffer: Buffer.from('zip') });

		await expect(dialog.getByText(/“skill-1” already exists/)).toBeVisible();
		await expect(dialog.getByText('/fresh, 1 file, 100 B')).toBeVisible();
		await dialog
			.getByRole('radiogroup', { name: 'What to do with skill-1' })
			.getByRole('radio', { name: 'Replace' })
			.click();
		await dialog.getByRole('button', { name: 'Import 2 skills' }).click();

		await expect(page.getByText('1 skill created, 1 skill replaced.')).toBeVisible();
		await expect(dialog).toHaveCount(0);
		const confirm = calls.filter((c) => c.path === '/upload');
		expect(confirm).toHaveLength(2);

		await page.goto('/workspace/skills/edit?id=skill-1');
		await expect(page.getByRole('heading', { name: 'Files' })).toBeVisible();
		await expect(page.getByText('scripts/run.py')).toBeVisible();
		await expect(page.getByText('12.3 KiB')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Download as zip' })).toBeVisible();
	});
});

test('/workspace/skills has no accessibility findings', async ({ page }) => {
	await mockWorkspaceBackend(page);
	await mockSkillsApi(page, [skill(1), skill(2, { is_active: false }), skill(3, { write_access: false })]);
	await page.goto('/workspace/skills');
	await expectAccessible(page, page.getByText('Skill 1', { exact: true }));
});
