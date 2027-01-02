import type { Page } from '@playwright/test';
import { expectAccessible } from './accessibility';
import { json } from './chat-helpers';
import { expect, test } from './test';
import { mockWorkspaceBackend } from './workspace-helpers';

// Watching and steering the local server from a phone (docs/plans/mobile-app.md, phase 5).
const SCREEN = { width: 390, height: 693 };
test.use({ hasTouch: true, isMobile: true, viewport: SCREEN });

const profile = (name: string, isDefault: boolean) => ({
	profile: {
		profile_id: 1,
		name,
		display_name: `${name} model`,
		is_default: isDefault,
		created_at: 1,
		archived_at: null
	},
	version: {
		version_id: 1,
		profile_id: 1,
		version: 3,
		created_at: 1,
		created_by: null,
		note: null,
		arch: 'moe',
		alias: name,
		model_path: `{LLAMA_MODELS}/${name}-a-long-file-name-Q4_K_XL-00001-of-00002.gguf`,
		hf_repo: '',
		hf_pattern: '',
		ctx: 175000,
		threads: 6,
		ngl: 99,
		moe: 40,
		override_tensors: null,
		parallel: 1,
		cache_k: 'q8_0',
		cache_v: 'q8_0',
		batch: 512,
		ubatch: 512,
		spec: [],
		samplers: [],
		extra: [],
		reasoning_effort_default: 'medium',
		notes: ''
	}
});

/** How far the page scrolls sideways (LAY-4: not at all). */
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** A server whose state the page changes: Start, Stop and Switch profile. */
async function mockServer(page: Page, served: string | null) {
	await mockWorkspaceBackend(page, { role: 'admin' });
	await page.route('**/api/config', (route) =>
		json(route, { name: 'local-llm', version: 'test', features: { enable_benchmarks: true } })
	);
	const seen = { served, switches: [] as unknown[], stops: 0 };
	await page.route(/\/api\/v1\/benchmarks\/profiles\/\?/, (route) =>
		json(route, [profile('qwen4', true), profile('ling3', false)])
	);
	await page.route('**/api/v1/benchmarks/serve/**', (route) => {
		const path = new URL(route.request().url()).pathname.split('/serve/')[1];
		if (path === 'check')
			return json(route, {
				port: 8090,
				model: seen.served,
				profile: seen.served,
				running: seen.served !== null,
				ready: seen.served !== null,
				served: seen.served && { version: 3, ctx: 175000, argv: ['llama-server', '-c', '175000'], used_by: null },
				ended: null
			});
		if (path === 'preview')
			return json(route, {
				profile: 'qwen4',
				version: 3,
				argv: ['llama-server', '-m', '/models/qwen4.gguf', '-ngl', '99', '--n-cpu-moe', '40', '-c', '175000'],
				config_id: 'c98ef02c',
				config_lines: [],
				warning: null
			});
		if (path === 'stream')
			return route.fulfill({
				status: 200,
				contentType: 'text/event-stream',
				body: `data: ${JSON.stringify({ line: `main: loading ${seen.served}` })}\n\ndata: ${JSON.stringify({ line: 'srv  update_slots: all slots are idle' })}\n\n`
			});
		if (path === 'switch' && route.request().method() === 'GET')
			return json(route, { current: { profile: seen.served, model: seen.served }, jobs: ['tests'], blocked: null });
		if (path === 'switch') {
			const body = route.request().postDataJSON();
			seen.switches.push(body);
			seen.served = body.profile;
			return json(route, { started: true });
		}
		if (path === 'stop') {
			seen.stops += 1;
			seen.served = null;
			return json(route, { stopped: true });
		}
		if (path === 'start') {
			seen.served = route.request().postDataJSON().profile;
			return json(route, { started: true });
		}
		return json(route, { weights_present: true });
	});
	await page.route(/\/api\/v1\/benchmarks\/profiles\/\?.*kind=embedding/, (route) => json(route, []));
	await page.route('**/api/v1/benchmarks/embedder/status', (route) =>
		json(route, {
			running: false,
			ready: false,
			profile: null,
			model: null,
			config_id: null,
			port: 8092,
			log: [],
			ended: false
		})
	);
	await page.route(/\/api\/v1\/benchmarks\/live\/(\?|$)/, (route) =>
		json(route, {
			run: seen.served && { run_id: 1, model: seen.served, config_id: 'c98ef02c', port: 8090, started_at: 1700000000 },
			summary: {},
			deltas: {},
			requests: 0,
			recent_samples: [
				{
					sample_id: 1,
					at: 1700000000,
					util_pct: 98,
					mem_used_mib: 5612,
					mem_total_mib: 6144,
					power_w: 98.2,
					sm_mhz: 1575,
					temp_c: 71
				}
			],
			warning: null
		})
	);
	return seen;
}

test('what is served, Stop and Switch profile are on the first screen, and a switch names what it stops', async ({
	page
}) => {
	const seen = await mockServer(page, 'ling3');
	await page.goto('/server');
	const status = page.getByRole('region', { name: 'Chat model' });
	await expect(status).toContainText('ling3 v3');
	await expect(status).toContainText('Serving');
	await expect(status.getByRole('button', { name: 'Stop model' })).toBeInViewport({ ratio: 1 });
	const open = status.getByRole('button', { name: 'Switch profile' });
	await expect(open).toBeInViewport({ ratio: 1 });
	expect((await open.boundingBox())?.height).toBeGreaterThanOrEqual(44);
	expect(await sideways(page)).toBeLessThanOrEqual(0);

	await open.tap();
	const dialog = page.getByRole('dialog', { name: 'Switch profile' });
	await dialog.getByRole('combobox', { name: 'Serve instead' }).tap();
	await expect(page.getByRole('option')).toHaveText(['qwen4 (default) · qwen4 model']);
	await page.getByRole('option').tap();
	await expect(dialog).toContainText('Serving it stops ling3, and any reply it is writing.');
	await expect(dialog).toContainText('The Tests run on ling3 will stop.');
	expect(seen.switches).toEqual([]);
	await dialog.getByRole('button', { name: 'Switch profile' }).tap();
	await expect(dialog).toBeHidden();
	await expect(status).toContainText('qwen4 v3');
	expect(seen.switches).toEqual([{ profile: 'qwen4', stop_jobs: ['tests'] }]);
	// The log is the new server's.
	await status.getByRole('button', { name: /^Server log/ }).tap();
	await expect(page.getByText('main: loading qwen4')).toBeVisible();
	await expect(page.getByText('main: loading ling3')).toHaveCount(0);

	await status.getByRole('button', { name: 'Stop model' }).tap();
	await expect(status).toContainText('Nothing is served.');
	expect(seen.stops).toBe(1);
});

test('Serve is on the first screen, and a wrong override opens its section', async ({ page }) => {
	await mockServer(page, null);
	await page.goto('/server');
	const start = page.getByRole('button', { name: 'Serve qwen4', exact: true });
	await expect(page.getByText('c98ef02c')).toBeVisible();
	await expect(start).toBeInViewport({ ratio: 1 });
	expect(await sideways(page)).toBeLessThanOrEqual(0);

	const overrides = page.getByRole('button', { name: /^Overrides/ });
	await expect(overrides).toHaveAttribute('aria-expanded', 'false');
	await overrides.tap();
	await page.getByRole('textbox', { name: /GPU layers/ }).fill('many');
	await overrides.tap();
	await expect(overrides).toContainText('1 set');
	await start.tap();
	await expect(page.getByRole('textbox', { name: /GPU layers/ })).toBeFocused();
	await expect(page.getByText('Enter a whole number of layers, 0 or more.')).toBeVisible();
});

test('Live fits the screen, its tables scrolling inside their own frames', async ({ page }) => {
	await mockServer(page, 'ling3');
	await page.goto('/benchmarks/live');
	await page.getByRole('button', { name: /^Every measurement/ }).tap();
	const samples = page.getByRole('region', { name: 'Latest samples' });
	await expect(samples).toContainText('5,612');
	// Wider than the screen, so it scrolls in its own frame rather than moving the page.
	expect(await samples.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeGreaterThan(0);
	expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test('Serve has no accessibility findings at phone width', async ({ page }) => {
	await mockServer(page, 'ling3');
	await page.goto('/server');
	// The checks reload the page in each theme, which folds the log again.
	await expectAccessible(
		page,
		page.getByRole('button', { name: 'Switch profile' }),
		page.getByRole('button', { name: /^Server log/ })
	);
});
