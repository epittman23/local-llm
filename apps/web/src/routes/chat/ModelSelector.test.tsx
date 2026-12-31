import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ModelSelector, matchModel, modelDetail, storedDefault } from './ModelSelector';
import { openModelPicker } from './modelPickerStore';

const update = vi.hoisted(() => vi.fn(async (_: unknown) => undefined));
const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, config: {} as Record<string, unknown> }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/settings/userSettings', () => ({
	useUserSettings: () => ({ settings: state.settings, update })
}));
vi.mock('@/lib/stores/authStore', () => ({
	useAuthStore: (sel: (s: unknown) => unknown) => sel({ token: 't', user: { id: 'u1', role: 'admin' } })
}));
vi.mock('@/lib/stores/configStore', () => ({
	useConfigStore: (sel: (s: unknown) => unknown) => sel({ config: state.config })
}));
vi.mock('@/lib/useShortcuts', () => ({ useKeybindings: () => ({ openModelSelector: 'mod+shift+M' }) }));

const MODELS = [
	{ id: 'coder', name: 'Coder', info: { meta: { description: 'For **code**\nreview' } } },
	{ id: 'math', name: 'Math', info: { base_model_id: 'qwen/qwen3.6-27b' } },
	{ id: 'qwen/qwen-2.5', name: 'qwen/qwen-2.5', info: { meta: { tags: [{ name: 'local' }] } } },
	{ id: 'hidden', name: 'Hidden', info: { meta: { hidden: true } } }
];

function show(selected = ['coder'], props: Partial<Parameters<typeof ModelSelector>[0]> = {}) {
	const onChange = vi.fn();
	const view = render(
		<TooltipProvider>
			<ModelSelector models={MODELS} selected={selected} onChange={onChange} {...props} />
		</TooltipProvider>
	);
	return { onChange, view };
}
const open = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Model: ${name}` }));
const field = () => screen.getByRole('combobox', { name: 'Search models' });

beforeEach(() => {
	state.settings = {};
	state.config = {};
});
afterEach(() => {
	cleanup();
	update.mockClear();
	toast.success.mockClear();
});

describe('ModelSelector: the list (NAV-5, #943)', () => {
	it('lists the visible models, each with its second line, the current one marked', () => {
		show(['math']);
		open('Math');
		const options = screen.getAllByRole('option');
		expect(options.map((o) => o.textContent)).toEqual([
			'CCoderFor **code** review',
			'MMathqwen/qwen3.6-27b(current)',
			'Qqwen/qwen-2.5',
			'Add another model',
			'Make default'
		]);
		expect(screen.queryByText('Hidden')).toBeNull();
	});

	it('narrows to what is typed; ArrowDown then Enter chooses and closes the list', () => {
		const { onChange } = show();
		open('Coder');
		fireEvent.change(field(), { target: { value: '2.5' } });
		expect(screen.getAllByRole('option')).toHaveLength(1);
		fireEvent.keyDown(field(), { key: 'ArrowDown' });
		fireEvent.keyDown(field(), { key: 'Enter' });
		expect(onChange).toHaveBeenCalledExactlyOnceWith(['qwen/qwen-2.5']);
		expect(screen.queryByRole('listbox')).toBeNull();
	});

	it('keeps the picker when another model is chosen, so focus returns to it (NAV-4)', async () => {
		const { onChange, view } = show(['coder']);
		open('Coder');
		const before = screen.getByRole('button', { name: 'Model: Coder' });
		fireEvent.click(screen.getByRole('option', { name: /Math/ }));
		view.rerender(
			<TooltipProvider>
				<ModelSelector models={MODELS} selected={onChange.mock.calls[0][0]} onChange={onChange} />
			</TooltipProvider>
		);
		expect(screen.getByRole('button', { name: 'Model: Math' })).toBe(before);
	});

	it('picks the model pressed, and says when nothing matches', () => {
		const { onChange } = show();
		open('Coder');
		fireEvent.change(field(), { target: { value: 'zzz' } });
		expect(screen.getByText('No models match “zzz”')).toBeInTheDocument();
		fireEvent.change(field(), { target: { value: '' } });
		fireEvent.click(screen.getByRole('option', { name: /Math/ }));
		expect(onChange).toHaveBeenCalledExactlyOnceWith(['math']);
	});

	it('names its button after the model it shows (A11Y-2), and its tooltip gives the shortcut', async () => {
		show(['math']);
		const button = screen.getByRole('button', { name: 'Model: Math' });
		expect(button.textContent).toContain('Math');
		fireEvent.focus(button);
		expect((await screen.findAllByText(/Choose a model \(/)).length).toBeGreaterThan(0);
	});
});

describe('ModelSelector: Make default (#944)', () => {
	it('saves the selection, without empty ids, and closes the list', async () => {
		show(['math', '']);
		// With an empty slot the button says what to do, and lists both.
		open('Choose a model');
		fireEvent.click(screen.getByRole('button', { name: 'Make default' }));
		expect(update).toHaveBeenCalledExactlyOnceWith({ models: ['math'] });
		await act(async () => {});
		expect(toast.success).toHaveBeenCalledWith('Default model saved');
		expect(screen.queryByRole('listbox')).toBeNull();
	});

	it('is not offered when the selection already is the default: the user’s, else the server’s', () => {
		state.settings = { models: ['coder'] };
		show(['coder']);
		open('Coder');
		expect(screen.queryByRole('option', { name: /Make default/ })).toBeNull();
		cleanup();
		state.settings = {};
		state.config = { default_models: 'math' };
		show(['math']);
		open('Math');
		expect(screen.queryByRole('option', { name: /Make default/ })).toBeNull();
	});

	it('is no longer a line under the picker', () => {
		show(['coder']);
		expect(screen.queryByRole('button', { name: /default/i })).toBeNull();
	});
});

describe('ModelSelector: adding and removing a model', () => {
	const add = () => fireEvent.click(screen.getByRole('option', { name: /Add another model/ }));

	it('Add another model opens the new slot’s list at once and adds the model chosen', () => {
		const { onChange } = show();
		open('Coder');
		add();
		fireEvent.click(screen.getByRole('option', { name: /Math/ }));
		expect(onChange).toHaveBeenCalledExactlyOnceWith(['coder', 'math']);
		expect(screen.queryByRole('listbox')).toBeNull();
	});

	it('an added slot dismissed with no choice goes again, saving nothing, and focus returns to the button', async () => {
		const { onChange } = show();
		screen.getByRole('button', { name: 'Model: Coder' }).focus();
		open('Coder');
		add();
		fireEvent.keyDown(field(), { key: 'Escape' });
		await act(() => new Promise((done) => setTimeout(done, 0)));
		expect(onChange).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Model: Coder' }));
		// Opened again it is one model's list, not two slots.
		open('Coder');
		expect(screen.queryByRole('list', { name: 'Models in this chat' })).toBeNull();
	});

	it('Remove model drops that model', () => {
		const { onChange } = show(['coder', 'math']);
		open('2 models');
		fireEvent.click(screen.getByRole('button', { name: 'Remove model 2' }));
		expect(onChange).toHaveBeenCalledExactlyOnceWith(['coder']);
	});

	it('marks an empty saved slot as an error, in words on the button and in the list (FRM-2)', () => {
		show(['coder', '']);
		const button = screen.getByRole('button', { name: 'Model: Choose a model' });
		expect(button.getAttribute('aria-invalid')).toBe('true');
		fireEvent.click(button);
		expect(screen.getByRole('button', { name: 'Change model 2: Choose a model' })).toHaveTextContent(
			'Choose a model or remove this one'
		);
	});
});

describe('ModelSelector: opened from elsewhere', () => {
	it('openModelPicker() opens the slot asked for, but not while disabled', () => {
		const { view } = show(['coder', 'math'], { disabled: true });
		act(() => openModelPicker(1));
		expect(screen.queryByRole('listbox')).toBeNull();
		view.rerender(
			<TooltipProvider>
				<ModelSelector models={MODELS} selected={['coder', 'math']} onChange={vi.fn()} />
			</TooltipProvider>
		);
		act(() => openModelPicker(1));
		expect(screen.getByRole('option', { name: /Math.*current/ })).toBeInTheDocument();
	});

	it('does not open for a request made before it was on screen', () => {
		act(() => openModelPicker());
		show();
		expect(screen.queryByRole('listbox')).toBeNull();
	});
});

describe('ModelSelector: one button (under the message box, and in the phone’s bar)', () => {
	it('is one chip naming the model, opening the list with Add model', () => {
		const { onChange } = show(['coder']);
		open('Coder');
		expect(screen.getByRole('option', { name: /Add another model/ })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('option', { name: /Math/ }));
		expect(onChange).toHaveBeenCalledExactlyOnceWith(['math']);
	});

	it('Add model from the chip shows the new slot’s list, with a way back', () => {
		const { onChange } = show(['coder']);
		open('Coder');
		fireEvent.click(screen.getByRole('option', { name: /Add another model/ }));
		// Back drops the unfilled slot: one model again, so its list.
		fireEvent.click(screen.getByRole('button', { name: /All models/ }));
		expect(screen.getByRole('option', { name: /Coder.*current/ })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('option', { name: /Add another model/ }));
		fireEvent.click(screen.getByRole('option', { name: /Math/ }));
		expect(onChange).toHaveBeenCalledExactlyOnceWith(['coder', 'math']);
	});

	it('with several models reads "2 models" and lists them to change or remove', () => {
		const { onChange } = show(['coder', 'math']);
		open('2 models');
		fireEvent.click(screen.getByRole('button', { name: 'Remove model 2' }));
		expect(onChange).toHaveBeenLastCalledWith(['coder']);
		fireEvent.click(screen.getByRole('button', { name: /Make default/ }));
		expect(update).toHaveBeenCalledExactlyOnceWith({ models: ['coder', 'math'] });
		open('2 models');
		fireEvent.click(screen.getByRole('button', { name: 'Change model 2: Math' }));
		fireEvent.click(screen.getByRole('option', { name: /qwen-2\.5/ }));
		expect(onChange).toHaveBeenLastCalledWith(['coder', 'qwen/qwen-2.5']);
	});

	it('opens from openModelPicker() too', () => {
		show(['coder']);
		act(() => openModelPicker());
		expect(field()).toBeInTheDocument();
	});
});

describe('ModelSelector helpers', () => {
	it('modelDetail: Arena, then the description, then the base model in mono, else nothing', () => {
		expect(modelDetail({ id: 'arena-model', name: 'Arena Model', owned_by: 'arena' })).toEqual({
			text: 'Answers with a random model'
		});
		expect(modelDetail(MODELS[0])).toEqual({ text: 'For **code** review' });
		expect(modelDetail(MODELS[1])).toEqual({ text: 'qwen/qwen3.6-27b', mono: true });
		expect(modelDetail({ id: 'x', name: 'X' })).toBeNull();
	});

	it('matchModel matches the id, the name or a tag, ignoring case', () => {
		expect(matchModel('qwen/qwen3.6-27b', '3.6')).toBe(1);
		expect(matchModel('coder', 'COD')).toBe(1);
		expect(matchModel('x', 'loc', ['X', 'local'])).toBe(1);
		expect(matchModel('x', 'nope', ['X'])).toBe(0);
	});

	it('storedDefault prefers the user’s list without empty ids, then the server’s', () => {
		expect(storedDefault({ models: ['a', ''] }, 'b')).toEqual(['a']);
		expect(storedDefault({ models: [''] }, 'b,c')).toEqual(['b', 'c']);
		expect(storedDefault(null, null)).toEqual([]);
	});
});
