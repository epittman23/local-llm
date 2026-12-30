import type { Page } from '@playwright/test';
import { type MockWorkspace, mockChat, savedChat } from './chat-helpers';
import { expect, test } from './test';

// The Files tab of the chat sidebar and a workspace file in the canvas
// (docs/plans/chat-visibility.md, Phase 4; docs/plans/chat-sidebar.md), on the mocked backend.

const messages = [
	{ id: 'u1', role: 'user', content: 'Fit the survey model' },
	{ id: 'a1', role: 'assistant', content: 'The fit is in fit.py.', model: 'qwen', done: true }
];
const LONG = 'fit_regression_with_robust_standard_errors_and_a_long_name.py';
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);
const entry = (name: string, kind: string, size = 100) => ({ name, kind, size, mtime: 1_765_000_000 });

/** A workspace with a folder, a script, a page, a picture, a file too large to view and a link. */
const workspace = (): MockWorkspace => ({
	tree: {
		'': {
			path: '/workspace',
			entries: [
				entry('data', 'dir', 4096),
				entry('fit.py', 'file', 12_288),
				entry(LONG, 'file', 300),
				entry('plot.png', 'file', PNG.length),
				entry('report.html', 'file', 2_000),
				entry('survey_raw.parquet', 'file', 30 * 1024 * 1024),
				entry('latest', 'link', 0)
			],
			truncated: false
		},
		'/workspace/data': {
			path: '/workspace/data',
			entries: [entry('codebook.md', 'file', 3_120), entry('survey.csv', 'file', 2_048)],
			truncated: true
		}
	},
	files: {
		'/workspace/fit.py': 'import statsmodels.api as sm\nprint("fitted")\n',
		'/workspace/data/survey.csv': 'id,income\n1,42000\n2,51000\n',
		'/workspace/plot.png': PNG,
		'/workspace/report.html': '<!doctype html><p>The workspace report</p>',
		'/workspace/survey_raw.parquet': 'PAR1'
	}
});

/** A saved chat on a server whose code interpreter is on, so the chat has a workspace. */
const setup = (
	page: Page,
	{
		codeOn = true,
		...extra
	}: { workspace?: Record<string, MockWorkspace>; subagents?: Record<string, never[]>; codeOn?: boolean } = {}
) =>
	mockChat(page, {
		chats: [savedChat('c1', 'Survey analysis', messages)],
		user: { features: { enable_code_interpreter: codeOn } },
		workspace: { c1: workspace() },
		...extra
	});

/** Opens the chat sidebar from its one button and goes to its Files tab (it first opens on Plan). */
async function openFiles(page: Page) {
	await page.getByTestId('chat-sidebar-button').click();
	const panel = page.getByRole('complementary', { name: 'Activity' });
	await panel.getByRole('tab', { name: 'Files' }).click();
	return panel;
}

test.describe('the Files tab, wide', () => {
	test.use({ viewport: { width: 1440, height: 810 } });

	test('lists the workspace lazily, opens a file in the canvas and comes back to the folder it was in', async ({
		page
	}) => {
		const chat = await setup(page);
		await page.goto('/c/c1');
		await chat.socket.connected;
		await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
		// Nothing is listed (and no sandbox started) until the tab is opened.
		expect(chat.seen.workspace).toEqual([]);
		await page.getByTestId('chat-sidebar-button').click();
		const panel = page.getByRole('complementary', { name: 'Activity' });
		await expect(panel.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true');
		expect(chat.seen.workspace).toEqual([]);
		await panel.getByRole('tab', { name: 'Files' }).click();
		await expect(panel.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
		const list = panel.getByRole('list', { name: 'Sandbox files' });
		await expect(list.getByTestId('workspace-entry')).toHaveCount(7);
		expect(chat.seen.workspace).toEqual(['tree:']);
		await expect(panel.getByRole('button', { name: 'fit.py Python · 12 kB' })).toBeVisible();
		const link = list.getByTestId('workspace-entry').filter({ hasText: 'latest' });
		await expect(link).toContainText("Link · can't be opened here");
		await expect(link.getByRole('button')).toHaveCount(0);

		// A folder lists once; closing and opening it again asks nothing.
		const data = panel.getByRole('button', { name: 'data', exact: true });
		await data.click();
		await expect(data).toHaveAttribute('aria-expanded', 'true');
		await expect(panel.getByRole('button', { name: 'survey.csv CSV · 2.0 kB' })).toBeVisible();
		await expect(panel.getByTestId('workspace-more')).toHaveText(
			'More not shown. Download as a zip to get everything.'
		);
		await data.click();
		await data.click();
		await expect(panel.getByRole('button', { name: 'survey.csv CSV · 2.0 kB' })).toBeVisible();
		expect(chat.seen.workspace).toEqual(['tree:', 'tree:/workspace/data']);

		// A file opens read-only in the canvas, which takes the side panel's place (CNV-2).
		await panel.getByRole('button', { name: 'survey.csv CSV · 2.0 kB' }).click();
		const canvas = page.getByRole('complementary', { name: 'Canvas' });
		await expect(canvas.getByRole('heading', { name: 'survey.csv CSV, from the sandbox' })).toBeVisible();
		await expect(page).toHaveURL(/canvas=ws%3A%2Fworkspace%2Fdata%2Fsurvey\.csv/);
		await expect(panel).toHaveCount(0);
		await expect(canvas.getByTestId('canvas-csv')).toContainText('51000');
		await expect(canvas.getByRole('button', { name: 'Edit document' })).toHaveCount(0);

		// Back to files: the panel on Files, the folder still open, the file's row focused; nothing listed again.
		await canvas.getByRole('button', { name: 'Back to files' }).click();
		await expect(canvas).toHaveCount(0);
		await expect(panel.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
		await expect(data).toHaveAttribute('aria-expanded', 'true');
		await expect(panel.getByRole('button', { name: 'survey.csv CSV · 2.0 kB' })).toBeFocused();
		expect(chat.seen.workspace.filter((r) => r.startsWith('tree'))).toEqual(['tree:', 'tree:/workspace/data']);
	});

	test('downloads a file, a folder and the whole workspace; a file over 10 MiB only downloads', async ({ page }) => {
		const chat = await setup(page);
		await page.goto('/c/c1');
		await chat.socket.connected;
		const panel = await openFiles(page);
		await expect(panel.getByRole('list', { name: 'Sandbox files' })).toBeVisible();

		let download = page.waitForEvent('download');
		await panel.getByRole('button', { name: 'Download fit.py' }).click();
		expect((await download).suggestedFilename()).toBe('fit.py');
		download = page.waitForEvent('download');
		await panel.getByRole('button', { name: 'Download data as a zip' }).click();
		expect((await download).suggestedFilename()).toBe('data.zip');
		download = page.waitForEvent('download');
		await panel.getByRole('button', { name: 'Download as zip' }).click();
		expect((await download).suggestedFilename()).toBe('workspace.zip');
		expect(chat.seen.workspace).toEqual(
			expect.arrayContaining(['file:/workspace/fit.py', 'zip:/workspace/data', 'zip:'])
		);

		const huge = panel.getByTestId('workspace-entry').filter({ hasText: 'survey_raw.parquet' });
		await expect(huge).toContainText('File · 30 MB · too large to view here');
		await expect(huge.getByRole('button')).toHaveCount(1);
		download = page.waitForEvent('download');
		await huge.getByRole('button', { name: 'Download survey_raw.parquet' }).click();
		expect((await download).suggestedFilename()).toBe('survey_raw.parquet');
	});

	test('a failed download says so in a toast', async ({ page }) => {
		const chat = await setup(page);
		await page.goto('/c/c1');
		await chat.socket.connected;
		const panel = await openFiles(page);
		await expect(panel.getByRole('list', { name: 'Sandbox files' })).toBeVisible();
		chat.workspace.c1.status = 413;
		await panel.getByRole('button', { name: 'Download data as a zip' }).click();
		await expect(page.getByText('“data” is over 500 MiB, too large to download as a zip.')).toBeVisible();
	});

	test('shows a page in the sandboxed frame and a picture from its bytes', async ({ page }) => {
		const chat = await setup(page);
		await page.goto('/c/c1');
		await chat.socket.connected;
		const panel = await openFiles(page);
		await panel.getByRole('button', { name: /^report\.html HTML/ }).click();
		const canvas = page.getByRole('complementary', { name: 'Canvas' });
		const frame = canvas.getByTitle('Preview of report.html');
		await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
		await expect(
			page.frameLocator('iframe[title="Preview of report.html"]').getByText('The workspace report')
		).toBeVisible();
		expect(chat.seen.workspace).toContain('file-html:/workspace/report.html');
		await canvas.getByRole('button', { name: 'Back to files' }).click();
		await panel.getByRole('button', { name: /^plot\.png Image/ }).click();
		const img = canvas.getByRole('img', { name: 'plot.png' });
		await expect(img).toHaveAttribute('src', /^blob:/);
		await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1);
	});

	test('says the agent is using the workspace, and lists it on Try again', async ({ page }) => {
		const chat = await setup(page);
		chat.workspace.c1.status = 409;
		chat.workspace.c1.detail = 'The agent is using the sandbox. Try again in a moment.';
		await page.goto('/c/c1');
		await chat.socket.connected;
		const panel = await openFiles(page);
		await expect(panel.getByRole('status')).toContainText('The agent is using the sandbox');
		chat.workspace.c1.status = undefined;
		await panel.getByRole('button', { name: 'Try again' }).click();
		await expect(panel.getByRole('list', { name: 'Sandbox files' })).toBeVisible();
	});

	test("says while it lists that a stopped workspace starts first, and when the sandbox can't open it", async ({
		page
	}) => {
		const chat = await setup(page);
		chat.workspace.c1.delay = 1500;
		await page.goto('/c/c1');
		await chat.socket.connected;
		const panel = await openFiles(page);
		await expect(panel.getByTestId('files-loading')).toContainText('A stopped sandbox starts first');
		await expect(panel.getByRole('list', { name: 'Sandbox files' })).toBeVisible();
		chat.workspace.c1 = { status: 503, detail: 'No sandbox' };
		await panel.getByRole('button', { name: 'Refresh the files' }).click();
		await expect(panel.getByRole('status')).toContainText("Couldn't open the sandbox");
	});

	test('a chat with a running sub-agent opens on Agents, with Files beside it; an empty workspace says so', async ({
		page
	}) => {
		const chat = await setup(page, {
			workspace: { c1: { tree: { '': { path: '/workspace', entries: [], truncated: false } } } },
			subagents: {
				c1: [
					{
						id: 's1',
						title: 'Sub-agent: Check the data',
						task: 'Check the data',
						mode: 'foreground',
						state: 'running',
						started_at: 1_765_000_000,
						duration: 30,
						context: null,
						last_step: null
					} as never
				]
			}
		});
		await page.goto('/c/c1');
		await chat.socket.connected;
		const button = page.getByTestId('chat-sidebar-button');
		await expect(button).toHaveAccessibleName('1 agent running');
		await button.click();
		const panel = page.getByRole('complementary', { name: 'Activity' });
		await expect(panel.getByRole('tab', { name: 'Agents' })).toHaveAttribute('aria-selected', 'true');
		expect(chat.seen.workspace).toEqual([]);
		await panel.getByRole('tab', { name: 'Files' }).click();
		await expect(panel.getByText('The sandbox is empty')).toBeVisible();
	});

	test('a chat where code cannot run says it has no workspace, and lists nothing', async ({ page }) => {
		const chat = await setup(page, { codeOn: false });
		await page.goto('/c/c1');
		await chat.socket.connected;
		const panel = await openFiles(page);
		await expect(panel.getByRole('heading', { name: 'This chat has no sandbox' })).toBeVisible();
		await expect(panel.getByRole('list', { name: 'Sandbox files' })).toHaveCount(0);
		expect(chat.seen.workspace).toEqual([]);
	});
});

test.describe('the Files tab, phone', () => {
	test.use({ viewport: { width: 390, height: 693 }, hasTouch: true, isMobile: true });

	test('opens as a sheet with 44 px rows, cuts long names, and goes to the canvas and back, with no sideways scroll', async ({
		page
	}) => {
		const chat = await setup(page);
		await page.goto('/c/c1');
		await chat.socket.connected;
		// On a phone a saved chat's Activity is in its menu.
		const menu = page.getByRole('button', { name: 'Chat menu', exact: true });
		const box = await menu.boundingBox();
		expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
		expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
		await menu.tap();
		await page.getByRole('menuitem', { name: 'Activity' }).tap();
		const sheet = page.getByRole('dialog', { name: 'Activity', exact: true });
		const tab = sheet.getByRole('tab', { name: 'Files' });
		await tab.tap();
		await expect(tab).toHaveAttribute('aria-selected', 'true');
		expect((await tab.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		const data = sheet.getByRole('button', { name: 'data', exact: true });
		await expect(data).toBeVisible();
		for (const target of [data, sheet.getByRole('button', { name: 'Download data as a zip' })]) {
			const b = await target.boundingBox();
			expect(b?.height ?? 0).toBeGreaterThanOrEqual(44);
			expect(b?.width ?? 0).toBeGreaterThanOrEqual(44);
		}
		const long = sheet.getByText(LONG);
		await expect(long).toHaveAttribute('title', LONG);
		expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
		await data.tap();
		await expect(sheet.getByRole('button', { name: 'survey.csv CSV · 2.0 kB' })).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
		expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

		await sheet.getByRole('button', { name: 'fit.py Python · 12 kB' }).tap();
		const canvas = page.getByRole('dialog', { name: 'fit.py Python, from the sandbox' });
		await expect(canvas.getByRole('code')).toContainText('print("fitted")');
		const back = canvas.getByRole('button', { name: 'Back to files' });
		expect((await back.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
		await back.tap();
		await expect(sheet.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
		await expect(sheet.getByRole('button', { name: 'survey.csv CSV · 2.0 kB' })).toBeVisible();
	});
});
