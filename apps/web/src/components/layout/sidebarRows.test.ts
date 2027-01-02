import { describe, expect, it } from 'vitest';
import { DEFAULT_CHOICES, moveChoice, parseChoices, stepChoice } from './sidebarRows';

describe('parseChoices', () => {
	it('is the default for nothing saved, or for what is not a list of choices', () => {
		for (const saved of [undefined, null, 'x', {}, [], [1, null, { shown: true }]])
			expect(parseChoices(saved)).toEqual(DEFAULT_CHOICES);
	});
	it('keeps the saved order, puts a row it lacks in More, and keeps an id it does not know', () => {
		const choices = parseChoices([
			{ id: 'admin', shown: true },
			{ id: 'from-a-newer-version', shown: true },
			{ id: 'admin', shown: false },
			{ id: 'search' }
		]);
		expect(choices.slice(0, 3)).toEqual([
			{ id: 'admin', shown: true },
			{ id: 'from-a-newer-version', shown: true },
			{ id: 'search', shown: false }
		]);
		expect(choices).toHaveLength(DEFAULT_CHOICES.length + 1);
		expect(choices.slice(3).every((c) => !c.shown)).toBe(true);
	});
});

describe('the Server row', () => {
	it('is in the sidebar by default, after Benchmarks, and in More for a sidebar arranged before it existed', () => {
		const shown = DEFAULT_CHOICES.filter((c) => c.shown).map((c) => c.id);
		expect(shown.slice(-2)).toEqual(['benchmarks', 'server']);
		const arranged = parseChoices([{ id: 'benchmarks', shown: true }]);
		expect(arranged.find((c) => c.id === 'server')).toEqual({ id: 'server', shown: false });
	});
});

describe('moveChoice', () => {
	const list = ['a', 'b', 'c', 'd'].map((id) => ({ id, shown: true }));
	const ids = (from: string, to: string) =>
		moveChoice(list, from, to)
			.map((c) => c.id)
			.join('');
	it('puts a row where the other is, either way', () => {
		expect(ids('a', 'c')).toBe('bcad');
		expect(ids('d', 'b')).toBe('adbc');
	});
	it('steps past the next row the account may use, and stops at the ends', () => {
		const step = (id: string, by: 'up' | 'down') =>
			stepChoice(list, id, by, ['a', 'c', 'd'])
				.map((c) => c.id)
				.join('');
		expect(step('c', 'up')).toBe('cabd');
		expect(step('a', 'down')).toBe('bcad');
		expect(step('a', 'up')).toBe('abcd');
		expect(step('d', 'down')).toBe('abcd');
	});
	it('changes nothing for itself or an unknown row', () => {
		expect(moveChoice(list, 'a', 'a')).toBe(list);
		expect(moveChoice(list, 'a', 'z')).toBe(list);
	});
});
