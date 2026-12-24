import type { Page } from '@playwright/test';
import { json, mockChat } from './chat-helpers';
import { expect, test } from './test';

/** Stands in for the desktop app's bridge (apps/desktop/src/preload.ts), with one update on offer. */
async function offerUpdate(page: Page) {
	await page.addInitScript(() => {
		const offer = { status: 'available', offer: 7, effect: 'backend', stopsModel: false, desktop: false };
		const applied: number[] = [];
		Object.assign(window, {
			applied,
			lllmDesktop: {
				platform: 'linux',
				version: '0.1.0',
				updates: {
					get: async () => offer,
					onChange: () => () => {},
					apply: async (n: number) => void applied.push(n),
					dismiss: async () => {},
					openLog: async () => {}
				}
			}
		});
	});
}

for (const [width, height] of [
	[1440, 810],
	[390, 693]
]) {
	test(`the update notice sits at the top right, clear of the page's header, and asks before it stops something (${width} px)`, async ({
		page
	}) => {
		await page.setViewportSize({ width, height });
		await mockChat(page, { user: { role: 'admin' } });
		await page.route('**/api/running', (route) =>
			json(route, { replies: 2, jobs: ['tests'], uploads: 0, served: 'ling3' })
		);
		await offerUpdate(page);
		await page.goto('/');

		const update = page.getByRole('button', { name: 'Update available' });
		await expect(update).toBeVisible();
		const dismiss = page.getByRole('button', { name: 'Dismiss' });
		const edge = await dismiss.boundingBox();
		expect(width - ((edge?.x ?? 0) + (edge?.width ?? 0))).toBeLessThan(40);
		await expect
			.poll(async () => {
				const top = (await update.boundingBox())?.y ?? 0;
				const headers = await page
					.locator('[data-page-top]')
					.evaluateAll((all) => all.map((header) => header.getBoundingClientRect().bottom));
				return top - Math.max(0, ...headers);
			})
			.toBeGreaterThanOrEqual(8);

		await update.click();
		const dialog = page.getByRole('alertdialog', { name: 'Update local-llm now?' });
		await expect(dialog).toContainText('2 replies being written');
		await expect(dialog).toContainText('The served model, ling3, keeps running.');
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(update).toBeFocused();

		await update.click();
		await dialog.getByRole('button', { name: 'Update Anyway' }).click();
		expect(await page.evaluate(() => (window as unknown as { applied: number[] }).applied)).toEqual([7]);
	});
}
