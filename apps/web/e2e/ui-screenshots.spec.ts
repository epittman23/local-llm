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

for (const viewport of SIZES) {
	test(`/ui looks as recorded at ${viewport.width} px`, async ({ page }) => {
		test.slow();
		// Some examples show times relative to now.
		await page.clock.setFixedTime(new Date('2026-09-15T10:00:00Z'));
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
		await page.setViewportSize(viewport);
		await page.goto('/ui');
		await expect(page.getByText(/^All \d+ colour promises hold in this theme\.$/)).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		const ids = await page.locator('section[id][aria-labelledby]').evaluateAll((all) => all.map((s) => s.id));
		expect(ids.length).toBeGreaterThan(8);
		for (const id of ids) {
			// Soft, so one run reports every section that changed.
			await expect.soft(page.locator(`section[id="${id}"]`)).toHaveScreenshot(`${id}-${viewport.width}.png`);
		}
	});
}
