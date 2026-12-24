import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ModelReasoning } from '@/lib/apis/models';
import { useAuthStore } from '@/lib/stores/authStore';
import { EffortMenu } from './EffortMenu';
import { controlsFor, effortChoices, effortLabel } from './effort';
import type { ChatModel } from './useModels';

const local = (id: string, served = true): ChatModel => ({
	id,
	name: id,
	local: { profile: id, alias: id, served }
});
const cloud: ChatModel = { id: 'cloud', name: 'Cloud' };

let answers: Record<string, ModelReasoning>;
let asked: string[];
beforeEach(() => {
	answers = {};
	asked = [];
	useAuthStore.setState({ token: 't' });
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			const id = new URL(url, 'http://x').searchParams.get('id') ?? '';
			asked.push(id);
			return Response.json(answers[id] ?? { known: false, levels: [], off: false });
		})
	);
});

const show = (models: ChatModel[], value?: string) => {
	const onChange = vi.fn();
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<TooltipProvider>
				<EffortMenu models={models} value={value} onChange={onChange} />
			</TooltipProvider>
		</QueryClientProvider>
	);
	return onChange;
};
/** Radix opens a menu from the keyboard; jsdom has no pointer events for a click to. */
const openMenu = async (name: string) => fireEvent.keyDown(await screen.findByRole('button', { name }), { key: 'Enter' });
const options = () => screen.getAllByRole('menuitemradio').map((o) => o.textContent);

describe('the choices', () => {
	const levels = (list: string[], off = false): ModelReasoning => ({ known: true, levels: list, off });

	it('keeps the levels every model honours, Off first', () => {
		expect(effortChoices([levels(['low', 'high'], true), levels(['high', 'max'], true)])).toEqual(['none', 'high']);
		expect(effortChoices([levels(['low'], true), levels(['low'])])).toEqual(['low']);
		expect(effortChoices([levels(['low']), null])).toBeNull();
		expect(effortChoices([])).toBeNull();
	});

	it('offers a cloud model every level, and a local one only what it reported', () => {
		const silent = { known: false, levels: [], off: false };
		expect(controlsFor(false, silent)?.levels).toEqual(['low', 'medium', 'high']);
		expect(controlsFor(true, silent)).toBeNull();
		expect(controlsFor(false, undefined)).toBeNull();
	});

	it('names the levels in words', () => {
		expect(['none', 'off', 'low', 'xhigh', ''].map(effortLabel)).toEqual(['Off', 'Off', 'Low', 'Extra high', '']);
	});
});

describe('EffortMenu', () => {
	it('offers what the served model supports, and picks one', async () => {
		answers.a = { known: true, levels: ['low', 'high'], off: true };
		const onChange = show([local('a')]);
		await openMenu('Reasoning effort: Default');
		expect(options()).toEqual(['Default', 'Off', 'Low', 'High']);
		fireEvent.click(screen.getByRole('menuitemradio', { name: 'Off' }));
		expect(onChange).toHaveBeenCalledWith('none');
	});

	it('clears the value with Default, which names the level of the model entry', async () => {
		const onChange = show([{ ...cloud, info: { params: { reasoning_effort: 'medium' } } }], 'high');
		await openMenu('Reasoning effort: High');
		await waitFor(() => expect(options()).toEqual(['Default (Medium)', 'Off', 'Low', 'Medium', 'High']));
		fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default (Medium)' }));
		expect(onChange).toHaveBeenCalledWith(undefined);
	});

	it('is absent for a model with no reasoning control', async () => {
		answers.a = { known: true, levels: [], off: false };
		show([local('a')]);
		await waitFor(() => expect(asked).toEqual(['a']));
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('does not ask about a local model that is not served', () => {
		show([local('a', false)]);
		expect(asked).toEqual([]);
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('keeps a value the model does not support in view, marked, so it can be cleared', async () => {
		answers.a = { known: true, levels: [], off: false };
		show([local('a')], 'high');
		await openMenu('Reasoning effort: High, not supported by this model');
		expect(options()).toEqual(['Default', 'High (not supported)']);
	});

	it('treats a stored off as Off', async () => {
		answers.a = { known: true, levels: [], off: true };
		show([local('a')], 'off');
		await openMenu('Reasoning effort: Off');
		await waitFor(() => expect(options()).toEqual(['Default', 'Off']));
	});
});
