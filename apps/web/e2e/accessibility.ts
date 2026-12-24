import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect } from './test';

// WCAG 2.2 A and AA, as docs/guides/ui-standard.md's A11Y rules ask. axe finds
// what a machine can: names, roles, contrast, structure. It does not replace
// checking a page by keyboard.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Whether an element is an ImageButton showing nothing but initials ("AL" for
 * Ada Lovelace). They are a picture, not a label someone would read out to
 * press the button, so its name need not hold them.
 */
async function isInitialsPicture(page: Page, selector: string) {
	const { slot, text } = await page
		.locator(selector)
		.evaluate((el) => ({ slot: el.getAttribute('data-slot'), text: el.textContent?.trim() ?? '' }));
	return slot === 'image-button' && /^\p{Lu}{1,3}$/u.test(text);
}

/** Each finding as one line, so a failure names the rule and the element rather than printing axe's whole report. */
async function findings(page: Page): Promise<string[]> {
	const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	const lines: string[] = [];
	for (const { id, nodes } of violations) {
		for (const node of nodes) {
			const selector = node.target.join(' ');
			if (id === 'label-content-name-mismatch' && (await isInitialsPicture(page, selector))) continue;
			lines.push(`${id}: ${selector} | ${node.failureSummary?.split('\n')[1]?.trim()}`);
		}
	}
	return lines;
}

/** What /ui shows once it is all there: the colour check at its top, and the code editor it loads last. */
export const uiReady = (page: Page) => [
	page.getByText(/^All \d+ colour promises hold in this theme\.$/),
	page.getByText('Tool code', { exact: true }).locator('..').locator('.cm-editor')
];

/**
 * Scans the page that is open, in dark and in light. Each of `ready`
 * is something only the loaded page shows: without it a page still loading, or
 * one that crashed, would pass for having nothing on it.
 */
export async function expectAccessible(page: Page, ...ready: Locator[]) {
	// A fade caught halfway has a contrast the finished page does not.
	await page.emulateMedia({ reducedMotion: 'reduce' });
	for (const theme of ['dark', 'light']) {
		await page.evaluate((t) => localStorage.setItem('theme', t), theme);
		await page.reload();
		await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
		for (const sign of ready) await expect(sign).toBeVisible();
		expect(await findings(page), `${theme} theme`).toEqual([]);
	}
}
