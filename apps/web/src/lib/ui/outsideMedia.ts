import { create } from 'zustand';

// Loading a picture, a video or a page from another site tells that site the
// viewer's address and whatever its URL spells out, so text injected into a
// reply could send the chat away in one. Nothing outside is fetched until the
// person asks for that exact address (CNT-9 in docs/guides/ui-standard.md).

/** The absolute address of `src` when loading it would contact another site, else null. */
export function outsideUrl(src: string | null | undefined, base = window.location.href): string | null {
	if (!src) return null;
	try {
		const url = new URL(src, base);
		if (url.protocol === 'data:' || url.protocol === 'blob:') return null;
		return url.origin === new URL(base).origin ? null : url.href;
	} catch {
		return null; // not an address, so the browser fetches nothing
	}
}

/**
 * The same for a page, a video or an audio file, where an inline one counts
 * too: a `data:` page can load anything itself, and so can a playlist. Read
 * from the parsed address, since a browser drops a tab inside `da\tta:`.
 */
export function outsideEmbed(src: string, base = window.location.href): string | null {
	try {
		const url = new URL(src, base);
		if (url.protocol === 'data:' || url.protocol === 'blob:') return url.href;
	} catch {
		return null;
	}
	return outsideUrl(src, base);
}

/** What an address is called on screen: its host, or its scheme when it has none. */
export function hostOf(url: string): string {
	try {
		const { host, protocol } = new URL(url);
		return host || protocol;
	} catch {
		return url;
	}
}

// `to`, `from` and `values` are how an SVG animation sets an address.
const LOADING_ATTRIBUTES = ['href', 'xlink:href', 'src', 'poster', 'data', 'background', 'to', 'from'];

const cssUnescape = (css: string) =>
	css
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex) => {
			const code = Number.parseInt(hex, 16);
			return code <= 0x10ffff ? String.fromCodePoint(code) : '';
		})
		.replace(/\\(.)/g, '$1');

/** The outside addresses CSS would fetch: every `url()`, and the bare strings of `@import` and `image-set()`. */
function cssUrls(css: string): string[] {
	const text = cssUnescape(css);
	const urls = [...text.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)].map((m) => m[2]);
	const strings = [...text.matchAll(/(?:@import|image-set\()[^;{}]*/gi)].flatMap((m) =>
		[...m[0].matchAll(/(["'])(.*?)\1/g)].map((s) => s[2])
	);
	return [...urls, ...strings];
}

/**
 * Every outside address that showing this markup would fetch, read from a
 * document that loads nothing itself. A link's address is not one of them.
 */
export function outsideUrlsIn(markup: string): string[] {
	const found = new Set<string>();
	const add = (src: string) => {
		const url = outsideUrl(src);
		if (url) found.add(url);
	};
	const doc = new DOMParser().parseFromString(markup, 'text/html');
	for (const el of doc.querySelectorAll('*')) {
		const tag = el.localName;
		if (tag === 'style') cssUrls(el.textContent ?? '').forEach(add);
		for (const { name, value } of el.attributes) {
			if (name === 'srcset') for (const part of value.split(',')) add(part.trim().split(/\s+/)[0]);
			else if (name === 'values') value.split(';').forEach(add);
			else if (name === 'srcdoc') outsideUrlsIn(value).forEach(add);
			else if (LOADING_ATTRIBUTES.includes(name)) {
				if (tag !== 'a') add(value);
			} else if (/url|image-set/i.test(cssUnescape(value))) cssUrls(value).forEach(add);
		}
	}
	return [...found];
}

/**
 * The addresses the person asked for, until the page is reloaded. Held by
 * exact address, never by site: a second URL on the same host can carry
 * something the first did not.
 */
export const useOutsideMediaStore = create<{ allowed: ReadonlySet<string>; allow: (urls: string[]) => void }>(
	(set) => ({
		allowed: new Set(),
		allow: (urls) => set((s) => ({ allowed: new Set([...s.allowed, ...urls]) }))
	})
);
