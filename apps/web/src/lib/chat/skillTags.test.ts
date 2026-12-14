import { describe, expect, it } from 'vitest';
import { skillTagPrefix, splitSkillTags } from './skillTags';

describe('skillTagPrefix', () => {
	it('writes one tag per skill, then a space', () => {
		expect(
			skillTagPrefix([
				{ id: 'code-review', name: 'Code Review' },
				{ id: 'stats_1', name: 'Stats' }
			])
		).toBe('</code-review|Code Review></stats_1|Stats> ');
	});

	it('is empty for no skills', () => {
		expect(skillTagPrefix([])).toBe('');
	});

	it('drops angle brackets from a name and falls back to the id', () => {
		expect(skillTagPrefix([{ id: 'a', name: '<b>x</b>' }])).toBe('</a|bx/b> ');
		expect(skillTagPrefix([{ id: 'a', name: '' }])).toBe('</a|a> ');
	});

	it('leaves out an id the backend would not read', () => {
		expect(skillTagPrefix([{ id: 'Bad Id', name: 'Bad' }])).toBe('');
	});
});

describe('splitSkillTags', () => {
	it('reads the leading tags back as skills and returns the rest', () => {
		expect(splitSkillTags('</code-review|Code Review></stats_1|Stats> look at this')).toEqual({
			skills: [
				{ id: 'code-review', name: 'Code Review' },
				{ id: 'stats_1', name: 'Stats' }
			],
			text: 'look at this'
		});
	});

	it('round-trips what skillTagPrefix writes', () => {
		const skills = [{ id: 'x', name: 'X skill' }];
		expect(splitSkillTags(`${skillTagPrefix(skills)}hello`)).toEqual({ skills, text: 'hello' });
	});

	it('leaves a message without leading tags alone, a tag later in the text included', () => {
		expect(splitSkillTags('use </x|X> here')).toEqual({ skills: [], text: 'use </x|X> here' });
		expect(splitSkillTags('plain')).toEqual({ skills: [], text: 'plain' });
	});
});
