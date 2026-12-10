import { describe, expect, it } from 'vitest';
import { savedSwitches, switchesRecord } from './chatSwitches';

describe('chat switches in the chat record', () => {
	it('round-trips the switches and tools through the record', () => {
		const toggles = { webSearch: false, imageGeneration: true, codeInterpreter: true };
		const record = switchesRecord(toggles, ['calc']);
		expect(record).toEqual({
			features: { web_search: false, image_generation: true, code_interpreter: true },
			tool_ids: ['calc']
		});
		expect(savedSwitches({ models: ['m1'], ...record })).toEqual({ toggles, toolIds: ['calc'] });
	});

	it('finds nothing in a chat saved before switches were', () => {
		expect(savedSwitches({ models: ['m1'], params: {} })).toBeNull();
		expect(savedSwitches(null)).toBeNull();
		expect(savedSwitches({ features: 'on' })).toBeNull();
	});

	it('reads anything but true as off, and keeps only string tool ids', () => {
		expect(savedSwitches({ features: { web_search: 'yes', code_interpreter: 1 }, tool_ids: ['a', 2, null] })).toEqual({
			toggles: { webSearch: false, imageGeneration: false, codeInterpreter: false },
			toolIds: ['a']
		});
	});
});
