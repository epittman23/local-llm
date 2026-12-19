import type { Page } from '@playwright/test';

/** Rendered Markdown with what places itself absolutely: a task list's sr-only "Done:" and "Not done:", a
 * formula's hidden MathML and a code block. */
export const longMarkdown = (i: number) =>
	`Answer ${i}\n\n${'A long paragraph about the derivation. '.repeat(30)}\n\n- [x] done item\n- [ ] open item\n\n` +
	`The formula $$\\int_0^1 x^${i}\\,dx = \\frac{1}{${i + 1}}$$ and inline $e^{i\\pi}+1=0$.\n\n\`\`\`python\nprint(${i})\n\`\`\``;

/**
 * Every absolutely placed element whose containing block lies outside the scroller around it. Such an element
 * escapes that scroller's clipping and stretches an outer box, so the page scrolls past its end (#1149, #1239).
 * Each is described as `tag "text" in <scroller>`.
 */
export function escapedFromScrollers(page: Page) {
	return page.evaluate(() => {
		const escaped: string[] = [];
		for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
			if (getComputedStyle(el).position !== 'absolute') continue;
			let scroller = el.parentElement;
			while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
			const block = el.offsetParent;
			if (!scroller || !block || scroller.contains(block)) continue;
			escaped.push(
				`${el.tagName} "${(el.textContent ?? '').slice(0, 20)}" in ${scroller.tagName}.${scroller.className}`
			);
		}
		return escaped;
	});
}

/** How far the document itself scrolls; 0 for a page whose regions scroll inside it. */
export const documentOverflow = (page: Page) =>
	page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);
