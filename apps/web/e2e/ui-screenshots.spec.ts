import { uiReady } from './accessibility';
import { expect, test } from './test';

// Every shared component is on /ui, so a change to one shows here as a
// picture that no longer matches: one picture per section, at the two review
// sizes, in dark (the theme the app is mostly used in). A change that was
// meant is recorded with `bunx playwright test ui-screenshots
// --project=chromium --update-snapshots`; look at the new pictures before
// committing them (docs/guides/testing.md).
const SIZES = [
	{ width: 1440, height: 810 },
	{ width: 390, height: 693 }
];

// The pictures hold dates and numbers: the same on every machine.
test.use({ timezoneId: 'UTC', locale: 'en-US' });

// A section added to /ui goes here with its pictures; one that vanished fails.
const SECTIONS = 'actions canvas colour content data feedback forms navigation space states type'.split(' ');

for (const viewport of SIZES) {
	test(`/ui looks as recorded at ${viewport.width} px`, async ({ page }) => {
		test.slow();
		// Some examples show times relative to now.
		await page.clock.setFixedTime(new Date('2026-09-15T10:00:00Z'));
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
		await page.setViewportSize(viewport);
		await page.goto('/ui');
		for (const sign of uiReady(page)) await expect(sign).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		const ids = await page.locator('section[id][aria-labelledby]').evaluateAll((all) => all.map((s) => s.id));
		expect(ids.toSorted()).toEqual(SECTIONS);
		for (const id of ids) {
			// Soft, so one run reports every section that changed.
			await expect.soft(page.locator(`section[id="${id}"]`)).toHaveScreenshot(`${id}-${viewport.width}.png`, {
				// The canvas demo's sandboxed page paints when it likes, and is not a component.
				mask: [page.locator('iframe')]
			});
		}
	});
}
