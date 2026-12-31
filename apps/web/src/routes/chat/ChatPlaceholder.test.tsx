import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatGreeting, ChatSuggestions } from './ChatPlaceholder';

const auth = vi.hoisted(() => ({ name: 'Ada' as string | undefined }));
vi.mock('@/lib/stores/authStore', () => ({
	useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { name: auth.name } })
}));
vi.mock('@/lib/stores/configStore', () => ({
	useConfigStore: (sel: (s: unknown) => unknown) => sel({ config: { default_prompt_suggestions: [] } })
}));

const model = {
	id: 'coder',
	name: 'Coder',
	info: { meta: { suggestion_prompts: [{ content: 'Explain recursion', title: ['Recursion', 'in plain words'] }] } }
};

afterEach(cleanup);

describe('ChatSuggestions suggestions', () => {
	it('offers each suggestion as a button showing its title, sending its content when pressed', () => {
		const onSelect = vi.fn();
		render(<ChatSuggestions model={model} onSelect={onSelect} />);
		const button = screen.getByRole('button', { name: /Recursion/ });
		expect(button.textContent).toContain('in plain words');
		fireEvent.click(button);
		expect(onSelect).toHaveBeenCalledExactlyOnceWith('Explain recursion');
	});

	it('shows no suggestions when the model has none and the server has no defaults', () => {
		render(<ChatSuggestions model={{ id: 'm', name: 'M' }} onSelect={vi.fn()} />);
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('is a named list, and nothing at all under the default of none (#1065)', () => {
		render(<ChatSuggestions model={model} onSelect={vi.fn()} />);
		expect(screen.getByRole('list', { name: 'Suggested prompts' })).toBeInTheDocument();
		cleanup();
		const none = render(<ChatSuggestions model={{ id: 'qwen', name: 'Qwen Coder' }} onSelect={vi.fn()} />);
		expect(none.container).toBeEmptyDOMElement();
	});
});

describe('ChatGreeting', () => {
	it('welcomes the person by name, on the heading step (TYP-2)', () => {
		render(<ChatGreeting temporary={false} />);
		expect(screen.getByRole('heading', { level: 1, name: 'Welcome, Ada' }).className).toContain('text-heading');
		expect(screen.queryByText(/^Temporary chat: /)).toBeNull();
	});

	it('has no stray comma without a name', () => {
		auth.name = undefined;
		render(<ChatGreeting temporary={false} />);
		expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Welcome');
		auth.name = 'Ada';
	});

	it('says when the chat is temporary', () => {
		render(<ChatGreeting temporary />);
		expect(screen.getByText(/^Temporary chat: /)).toBeInTheDocument();
	});
});

describe('ChatSuggestions suggestion order (#927)', () => {
	it('keeps the source order and shows the first six, the same on every render', () => {
		const suggestion_prompts = Array.from({ length: 7 }, (_, i) => ({ content: `Prompt ${i + 1}` }));
		const shown = () => screen.getAllByRole('button').map((b) => b.textContent);
		const m = { id: 'm', name: 'M', info: { meta: { suggestion_prompts } } };
		const { rerender } = render(<ChatSuggestions model={m} onSelect={vi.fn()} />);
		const first = shown();
		expect(first).toEqual(['Prompt 1', 'Prompt 2', 'Prompt 3', 'Prompt 4', 'Prompt 5', 'Prompt 6']);
		rerender(<ChatSuggestions model={{ ...m }} onSelect={vi.fn()} />);
		expect(shown()).toEqual(first);
	});
});
