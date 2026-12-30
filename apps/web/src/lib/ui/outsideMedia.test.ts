// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { hostOf, outsidePage, outsideUrl, outsideUrlsIn } from './outsideMedia';

const BASE = 'https://app.example/c/1';

describe('outsideUrl', () => {
	it.each([
		['https://evil.example/a?q=1', 'https://evil.example/a?q=1'],
		['//evil.example/a', 'https://evil.example/a'],
		['/\\evil.example/a', 'https://evil.example/a'],
		['HTTP://EVIL.example/a', 'http://evil.example/a'],
		[' \thttps://evil.example/a', 'https://evil.example/a'],
		['http://app.example/a', 'http://app.example/a'],
		['https://app.example:8443/a', 'https://app.example:8443/a'],
		['https://app.example@evil.example/a', 'https://app.example@evil.example/a']
	])('%j is outside', (src, url) => expect(outsideUrl(src, BASE)).toBe(url));

	it.each([
		'/api/v1/files/x/content',
		'fig.png',
		'https://app.example/a',
		'data:image/png;base64,AA',
		'blob:x',
		'',
		null
	])('%j is not', (src) => expect(outsideUrl(src, BASE)).toBeNull());

	it('ignores what is not an address', () => expect(outsideUrl('https://', BASE)).toBeNull());
});

it('counts an inline page as outside, since it can load anything itself', () => {
	expect(outsidePage('data:text/html,<img src=//evil.example>')).toMatch(/^data:/);
	expect(outsidePage('/api/v1/files/x')).toBeNull();
});

it('names an address by its host, or its scheme', () => {
	expect(hostOf('https://evil.example/a')).toBe('evil.example');
	expect(hostOf('data:text/html,x')).toBe('data:');
	expect(hostOf('nonsense')).toBe('nonsense');
});

describe('outsideUrlsIn', () => {
	it.each([
		['an svg image', '<svg><image href="https://evil.example/a"/></svg>'],
		['an xlink image', '<svg><image xlink:href="https://evil.example/a"/></svg>'],
		['an img in a label', '<svg><foreignObject><img src="https://evil.example/a"></foreignObject></svg>'],
		['a srcset', '<img srcset="/x.png 1x, https://evil.example/a 2x">'],
		['an inline style', '<p style="background:url(https://evil.example/a)"></p>'],
		['a paint attribute', '<svg><rect fill="url(\'https://evil.example/a\')"/></svg>'],
		['a stylesheet', '<svg><style>.a{background:url("https://evil.example/a")}</style></svg>'],
		['an escaped url()', '<svg><style>.a{background:\\75 rl(https://evil.example/a)}</style></svg>'],
		['a commented url()', '<svg><style>.a{background:url(/**/https://evil.example/a)}</style></svg>'],
		['an import', '<svg><style>@import "https://evil.example/a";</style></svg>'],
		['an image-set', '<svg><style>.a{background:image-set("https://evil.example/a" 1x)}</style></svg>']
	])('finds %s', (_, markup) => expect(outsideUrlsIn(markup)).toEqual(['https://evil.example/a']));

	it('leaves links, local references and same-origin files alone', () => {
		expect(
			outsideUrlsIn(
				'<svg><a href="https://ok.example"><text>x</text></a><path marker-end="url(#arrow)"/><image href="/a.png"/></svg>'
			)
		).toEqual([]);
	});

	it('survives an escape that is no character', () =>
		expect(outsideUrlsIn('<style>.a{content:"\\ffffff"}</style>')).toEqual([]));
});
