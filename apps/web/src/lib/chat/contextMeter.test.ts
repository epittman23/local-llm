import { describe, expect, it } from 'vitest';
import {
	breakdownShares,
	contextLevel,
	contextLimit,
	contextShare,
	latestContext,
	levelText,
	parseContextReading,
	percentText,
	tokensText
} from './contextMeter';
import type { History } from './history';

const reading = (extra: Record<string, unknown> = {}) => {
	const r = parseContextReading({
		used: 32768,
		estimated: 30000,
		measured: true,
		window: 65536,
		threshold: 52000,
		breakdown: { system: 2000, tools: 6000, messages: 10000, steps: 14000, summary: 768, other: 5 },
		...extra
	});
	if (!r) throw new Error('the sample reading did not parse');
	return r;
};

describe('parseContextReading', () => {
	it('reads an event or a stored reading, keeping only the known parts', () => {
		expect(reading()).toEqual({
			used: 32768,
			estimated: 30000,
			measured: true,
			window: 65536,
			threshold: 52000,
			breakdown: { system: 2000, tools: 6000, messages: 10000, steps: 14000, summary: 768 }
		});
	});
	it('gives nothing without a size, and no window or threshold when they are missing or not positive', () => {
		expect(parseContextReading(null)).toBeNull();
		expect(parseContextReading({ used: 0 })).toBeNull();
		expect(parseContextReading({ used: 10, window: null, threshold: -1 })).toMatchObject({
			window: null,
			threshold: null
		});
	});
});

describe('the numbers', () => {
	it('shows the share of where compaction starts, rounded down', () => {
		const r = reading();
		expect(contextLimit(r)).toBe(52000);
		expect(contextShare(r)).toBeCloseTo(32768 / 52000);
		// Past it the scale is used up; `levelText` says more.
		expect(contextShare({ ...r, used: 52000 })).toBe(1);
		expect(contextShare({ ...r, used: 60000 })).toBe(1);
		expect(percentText(0.999)).toBe('99%');
		expect(percentText(12)).toBe('999%');
		// One decimal under 10%, rounded down too.
		expect(percentText(0.1)).toBe('10%');
		expect(percentText(0.09999)).toBe('9.9%');
		expect(percentText(0.029)).toBe('2.9%');
		expect(percentText(0.00891)).toBe('0.8%');
		expect(percentText(0.0004)).toBe('0.0%');
		expect(contextShare({ ...r, window: null })).toBeNull();
		expect(tokensText(1)).toBe('1 token');
		expect(tokensText(65536)).toBe('65,536 tokens');
	});
	it('measures against the window when compaction is off or would only start past it', () => {
		const r = reading();
		for (const threshold of [null, 65536, 80000]) {
			expect(contextLimit({ ...r, threshold })).toBe(65536);
			expect(contextShare({ ...r, threshold })).toBe(0.5);
		}
		expect(contextLimit({ ...r, window: null })).toBeNull();
	});
	it('warns from the threshold and goes red at the window, in words too', () => {
		const r = reading();
		expect(contextLevel(r)).toBe('ok');
		expect(levelText(r)).toBeNull();
		expect(contextLevel({ ...r, used: 52000 })).toBe('near');
		expect(levelText({ ...r, used: 52000 })).toBe('Past where earlier steps are summarized');
		expect(contextLevel({ ...r, used: 65536 })).toBe('full');
		expect(levelText({ ...r, used: 70000 })).toBe('The window is full');
		// Without a threshold, 90% of the window is the line.
		expect(contextLevel({ ...r, threshold: null, used: 60000 })).toBe('near');
		expect(levelText({ ...r, threshold: null, used: 60000 })).toBe('Nearly full');
		expect(contextLevel({ ...r, window: null })).toBe('ok');
	});
	it('draws the parts as shares of the limit, or of the request when it is larger or has none', () => {
		const r = reading();
		const parts = breakdownShares(r);
		expect(parts.map((p) => p.key)).toEqual(['system', 'tools', 'messages', 'steps', 'summary']);
		expect(parts[2].share).toBeCloseTo(10000 / 52000);
		const past = breakdownShares({ ...r, breakdown: { messages: 45000, steps: 15000 } });
		expect(past.map((p) => p.share)).toEqual([0.75, 0.25]);
		const noWindow = breakdownShares({ ...r, window: null });
		expect(noWindow.reduce((n, p) => n + p.share, 0)).toBeCloseTo(1);
	});
});

describe('latestContext', () => {
	const history = (messages: Record<string, unknown>[], currentId: string) =>
		({
			currentId,
			messages: Object.fromEntries(messages.map((m) => [m.id, { childrenIds: [], ...m }]))
		}) as unknown as History;

	it('takes the reading of the reply on screen, else the nearest earlier one', () => {
		const h = history(
			[
				{ id: 'u1', role: 'user', parentId: null },
				{ id: 'a1', role: 'assistant', parentId: 'u1', context: { used: 100, window: 1000 } },
				{ id: 'u2', role: 'user', parentId: 'a1' },
				{ id: 'a2', role: 'assistant', parentId: 'u2' },
				{ id: 'a2b', role: 'assistant', parentId: 'u2', context: { used: 500, window: 1000 } }
			],
			'a2'
		);
		expect(latestContext(h)?.used).toBe(100);
		expect(latestContext({ ...h, currentId: 'a2b' })?.used).toBe(500);
		expect(latestContext(history([], ''))).toBeNull();
	});
});
