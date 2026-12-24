import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect } from './test';

// WCAG 2.2 A and AA, as docs/guides/ui-standard.md's A11Y rules ask. axe finds
// what a machine can: names, roles, contrast, structure. It does not replace
// checking a page by keyboard.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Each finding as one line, so a failure names the rule and the element rather than printing axe's whole report. */
async function findings(page: Page): Promise<string[]> {
	const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	return violations.flatMap((v) =>
		v.nodes
			.map((n) => ({
				html: n.html,
				line: `${v.id}: ${n.target.join(' ')} | ${n.failureSummary?.split('\n')[1]?.trim()}`
			}))
			// Initials drawn as a profile picture ("AL" for Ada Lovelace) are a picture, not a
			// label someone would read out to press the button, so the name need not hold them.
			.filter((n) => !(v.id === 'label-content-name-mismatch' && n.html.includes('data-slot="image-button"')))
			.map((n) => n.line)
	);
}

/**
 * Scans the page that is open, in dark and in light. `ready` is something only
 * the loaded page shows: without it a page still loading, or one that crashed,
 * would pass for having nothing on it.
 */
export async function expectAccessible(page: Page, ready: Locator) {
	// A fade caught halfway has a contrast the finished page does not.
	await page.emulateMedia({ reducedMotion: 'reduce' });
	for (const theme of ['dark', 'light']) {
		await page.evaluate((t) => localStorage.setItem('theme', t), theme);
		await page.reload();
		await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
		await expect(ready).toBeVisible();
		expect(await findings(page), `${theme} theme`).toEqual([]);
	}
}
