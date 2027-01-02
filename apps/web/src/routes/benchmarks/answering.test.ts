import { describe, expect, it } from 'vitest';
import type { ChatModel } from '@/routes/chat/useModels';
import { blockerOf, defaultEntry, isServed, modelEntries, targetOf } from './answering';

const entry = (id: string, profile?: string): ChatModel => ({
	id,
	name: id,
	preset: true,
	info: { base_model_id: profile ? `${profile}-alias` : 'qwen/cloud' },
	...(profile ? { local: { profile, alias: `${profile}-alias`, served: false } } : {})
});
const cloud = entry('Cloud maths');
const ling = entry('Ling', 'ling3');
const qwen = entry('Qwen', 'qwen4');
const nothing = { running: false, ready: false };
const serving = (profile: string, ready = true) => ({ running: true, ready, profile, model: `${profile}-alias` });

describe('what answers a run', () => {
	it('offers Workspace entries only, without the hidden ones', () => {
		const plain: ChatModel = { id: 'qwen/cloud', name: 'plain' };
		const hidden: ChatModel = { ...cloud, id: 'h', info: { base_model_id: 'x', meta: { hidden: true } } };
		expect(modelEntries([plain, hidden, cloud, ling])).toEqual([cloud, ling]);
	});

	it('takes where it runs from the entry', () => {
		expect([targetOf(ling), targetOf(cloud)]).toEqual(['local', 'cloud']);
	});

	it('opens on the served entry, else a local one, and never on a paid one', () => {
		expect(defaultEntry([cloud, ling, qwen], serving('qwen4'))).toBe(qwen);
		expect(defaultEntry([cloud, ling, qwen], nothing)).toBe(ling);
		expect(defaultEntry([cloud], serving('qwen4'))).toBeUndefined();
	});

	it('goes by what Server serves, not by a model list from before a switch', () => {
		const stale = { ...ling, local: { profile: 'ling3', alias: 'ling3-alias', served: true } };
		expect(isServed(stale, serving('qwen4'))).toBe(false);
		expect(isServed(stale, { ...nothing, recorded: true })).toBe(true);
		expect(isServed(ling, { running: true, ready: true, profile: null, model: 'ling3-alias' })).toBe(true);
	});

	it('names the profile a local entry needs, whatever is served now', () => {
		expect(blockerOf(false, ling, nothing)).toEqual({
			title: 'Ling is not served',
			why: 'This entry needs the ling3 profile.',
			profile: 'ling3'
		});
		expect(blockerOf(false, ling, serving('qwen4'))).toEqual({
			title: 'Ling is not the served model',
			why: 'Server is serving qwen4; this entry needs the ling3 profile.',
			profile: 'ling3'
		});
		expect(blockerOf(false, ling, serving('ling3', false))?.title).toBe('Ling is still loading');
		expect(blockerOf(false, ling, serving('ling3'))).toBeNull();
	});

	it('needs no served model for a cloud entry, and any served model for a bare run', () => {
		expect(blockerOf(false, cloud, nothing)).toBeNull();
		expect(blockerOf(false, undefined, nothing)?.title).toBe('No model entry is chosen');
		expect(blockerOf(true, cloud, nothing)?.title).toBe('No local model is served');
		expect(blockerOf(true, undefined, serving('qwen4', false))?.title).toBe('The model is still loading');
		expect(blockerOf(true, undefined, serving('qwen4'))).toBeNull();
		expect(blockerOf(true, undefined, { ...nothing, recorded: true })).toBeNull();
	});
});
