// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPrompts } from '@/lib/apis/prompts';
import { AddMenu, type AttachAllowed, type ToolsProps, useAttach } from './InputMenus';

vi.mock('@/lib/apis/knowledge', () => ({
	searchKnowledgeBases: vi.fn(async () => ({ items: [{ id: 'kb1', name: 'Handbook' }] })),
	searchKnowledgeFiles: vi.fn(async () => ({ items: [] }))
}));
vi.mock('@/lib/apis/notes', () => ({ searchNotes: vi.fn(async () => ({ items: [] })) }));
vi.mock('@/lib/apis/chats', () => ({ getChatListBySearchText: vi.fn(async () => []) }));
vi.mock('@/lib/apis/prompts', () => ({ getPrompts: vi.fn(async () => []) }));
vi.mock('@/lib/stores/authStore', () => ({
	useAuthStore: (sel: (s: unknown) => unknown) => sel({ token: 't', user: { id: 'u1' } })
}));

const wrap = (ui: React.ReactNode) =>
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<MemoryRouter>
				<TooltipProvider>{ui}</TooltipProvider>
			</MemoryRouter>
		</QueryClientProvider>
	);

const OFF = { webSearch: false, imageGeneration: false, codeInterpreter: false };
const NO_TOOLS: ToolsProps = {
	tools: [],
	toolIds: [],
	onToolIds: () => {},
	buttons: OFF,
	toggles: OFF,
	onToggles: () => {},
	defaults: { toggles: OFF, toolIds: [] }
};
/** The + menu with what it attaches, as the page puts them together. */
function AttachMenu({
	tools = NO_TOOLS,
	canUpload,
	canWeb,
	notesEnabled,
	...on
}: Parameters<typeof useAttach>[0] & AttachAllowed & { tools?: ToolsProps }) {
	const attach = useAttach({ canUpload, canWeb, notesEnabled, ...on });
	return (
		<>
			{attach.elements}
			<AddMenu attach={attach} allowed={{ canUpload, canWeb, notesEnabled }} tools={tools} />
		</>
	);
}

const openMenu = (name: string) => fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });

// A closing dialog now returns focus to its opener (NAV-4), which opens the
// opener's tooltip, and Radix positions that with a ResizeObserver jsdom lacks.
vi.stubGlobal(
	'ResizeObserver',
	class {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
);

afterEach(() => {
	cleanup();
	Reflect.deleteProperty(globalThis, 'matchMedia');
});

describe('AttachMenu knowledge picker', () => {
	it('lists the matching knowledge bases and attaches the one pressed', async () => {
		const onItem = vi.fn();
		wrap(<AttachMenu onFiles={vi.fn()} onWeb={vi.fn()} onItem={onItem} canUpload canWeb notesEnabled={false} />);
		openMenu('Add to message');
		fireEvent.click(await screen.findByRole('menuitem', { name: /Attach knowledge/ }));
		const option = await screen.findByRole('option', { name: /Handbook/ });
		fireEvent.click(option);
		expect(onItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'kb1', type: 'collection' }));
		await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
	});

	it('says so when nothing matches', async () => {
		wrap(<AttachMenu onFiles={vi.fn()} onWeb={vi.fn()} onItem={vi.fn()} canUpload canWeb notesEnabled />);
		openMenu('Add to message');
		fireEvent.click(await screen.findByRole('menuitem', { name: /Reference chats/ }));
		expect(await screen.findByText('No results found')).toBeTruthy();
		expect(screen.queryByRole('option')).toBeNull();
	});
});

describe('AttachMenu Take photo', () => {
	const pointer = (coarse: boolean) =>
		vi.stubGlobal('matchMedia', (query: string) => ({
			matches: query === '(pointer: coarse)' && coarse,
			addEventListener() {},
			removeEventListener() {}
		}));
	const show = (onFiles = vi.fn()) => {
		wrap(<AttachMenu onFiles={onFiles} onWeb={vi.fn()} onItem={vi.fn()} canUpload canWeb notesEnabled={false} />);
		openMenu('Add to message');
	};

	it('on a touch device opens the camera and marks what it took as a photo', async () => {
		pointer(true);
		const onFiles = vi.fn();
		show(onFiles);
		const input = screen.getByLabelText('Take photo') as HTMLInputElement;
		expect(input.getAttribute('capture')).toBe('environment');
		const opened = vi.spyOn(input, 'click');
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Take photo' }));
		expect(opened).toHaveBeenCalled();
		const photo = new File(['x'], 'image.jpg', { type: 'image/jpeg' });
		fireEvent.change(input, { target: { files: [photo] } });
		expect(onFiles).toHaveBeenCalledWith([photo], { photo: true });
	});

	it('is not offered with a mouse', async () => {
		pointer(false);
		show();
		expect(await screen.findByRole('menuitem', { name: 'Upload files' })).toBeTruthy();
		expect(screen.queryByRole('menuitem', { name: 'Take photo' })).toBeNull();
	});
});

describe('The + menu’s switches and its count', () => {
	const add = (tools: Partial<ToolsProps>) =>
		wrap(
			<AttachMenu
				onFiles={vi.fn()}
				onWeb={vi.fn()}
				onItem={vi.fn()}
				canUpload
				canWeb
				notesEnabled={false}
				tools={{
					...NO_TOOLS,
					buttons: { webSearch: true, imageGeneration: false, codeInterpreter: true },
					toggles: { ...OFF, webSearch: true, codeInterpreter: true },
					defaults: { toggles: { ...OFF, webSearch: true, codeInterpreter: true }, toolIds: [] },
					...tools
				}}
			/>
		);
	const plus = () => screen.getByRole('button', { name: /^Add to message/, hidden: true });

	it('checks the features that are on, and switches one with the menu left open', async () => {
		const onToggles = vi.fn();
		add({ onToggles });
		openMenu('Add to message');
		const web = await screen.findByRole('menuitemcheckbox', { name: 'Web search' });
		expect(web).toHaveAttribute('aria-checked', 'true');
		expect(screen.queryByRole('menuitemcheckbox', { name: 'Image' })).toBeNull();
		fireEvent.click(web);
		expect(onToggles).toHaveBeenCalledExactlyOnceWith({ ...OFF, codeInterpreter: true });
		expect(screen.getByRole('menu')).toBeInTheDocument();
	});

	it('shows no count while everything is as the chat’s model starts it', () => {
		add({ tools: [{ id: 't1', name: 'Calc' }] });
		expect(plus()).toHaveAccessibleName('Add to message');
		expect(plus().textContent).toBe('');
	});

	it('counts what differs from the default, on or off, tools included', () => {
		add({
			tools: [
				{ id: 't1', name: 'Calc' },
				{ id: 't2', name: 'Units' }
			],
			toolIds: ['t2'],
			toggles: { ...OFF, codeInterpreter: true },
			defaults: { toggles: { ...OFF, webSearch: true, codeInterpreter: true }, toolIds: ['t1'] }
		});
		// Web search off, Calc off, Units on.
		expect(plus()).toHaveAccessibleName('Add to message, 3 changed from the default');
		expect(plus().textContent).toBe('3');
	});

	it('does not count a feature that is not offered, which goes with no message', () => {
		add({ buttons: OFF, toggles: OFF });
		expect(plus()).toHaveAccessibleName('Add to message');
	});

	it('leaves out a tool that no longer exists, which no menu could switch off', () => {
		add({
			tools: [{ id: 't1', name: 'Calc' }],
			toolIds: ['gone'],
			defaults: { toggles: { ...OFF, webSearch: true, codeInterpreter: true }, toolIds: ['gone too'] }
		});
		expect(plus()).toHaveAccessibleName('Add to message');
		openMenu('Add to message');
		expect(screen.getByRole('menuitem', { name: 'Tools' })).toHaveTextContent(/^Tools$/);
	});

	it('reaches the search over a long list of tools with Up from the first, and comes back with Down', async () => {
		add({ tools: Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, name: `Tool ${i}` })) });
		openMenu('Add to message');
		fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Tools' }), { key: 'ArrowRight' });
		const first = await screen.findByRole('menuitemcheckbox', { name: 'Tool 0' });
		act(() => first.focus());
		fireEvent.keyDown(first, { key: 'ArrowUp' });
		const search = screen.getByRole('textbox', { name: 'Search tools' });
		expect(search).toHaveFocus();
		fireEvent.change(search, { target: { value: '5' } });
		fireEvent.keyDown(search, { key: 'ArrowDown' });
		expect(screen.getByRole('menuitemcheckbox', { name: 'Tool 5' })).toHaveFocus();
	});

	it('holds the tools in a submenu that the keyboard reaches', async () => {
		const onToolIds = vi.fn();
		add({ tools: [{ id: 't1', name: 'Calc' }], onToolIds });
		openMenu('Add to message');
		fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Tools' }), { key: 'ArrowRight' });
		const calc = await screen.findByRole('menuitemcheckbox', { name: 'Calc' });
		fireEvent.keyDown(calc, { key: 'Enter' });
		expect(onToolIds).toHaveBeenCalledExactlyOnceWith(['t1']);
	});
});

describe('AttachMenu Insert prompt (docs/plans/skills.md, Phase 1)', () => {
	afterEach(() => vi.mocked(getPrompts).mockResolvedValue([]));

	it('is left out when nothing takes a prompt', async () => {
		wrap(<AttachMenu onFiles={vi.fn()} onWeb={vi.fn()} onItem={vi.fn()} canUpload canWeb notesEnabled={false} />);
		openMenu('Add to message');
		await screen.findByRole('menuitem', { name: /Attach knowledge/ });
		expect(screen.queryByRole('menuitem', { name: /Insert prompt/ })).toBeNull();
	});

	it('searches the saved prompts by command or title and hands over the one pressed', async () => {
		vi.mocked(getPrompts).mockResolvedValue([
			{ command: 'summary', content: 'Summarize this', title: 'Summary' },
			{ command: '/derive', content: 'Derive it', title: 'Derivation' }
		] as never);
		const onPrompt = vi.fn();
		wrap(
			<AttachMenu
				onFiles={vi.fn()}
				onWeb={vi.fn()}
				onItem={vi.fn()}
				canUpload
				canWeb
				notesEnabled={false}
				onPrompt={onPrompt}
			/>
		);
		openMenu('Add to message');
		fireEvent.click(await screen.findByRole('menuitem', { name: /Insert prompt/ }));
		expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
			'/summarySummary',
			'/deriveDerivation'
		]);
		fireEvent.change(screen.getByRole('textbox', { name: 'Search prompts' }), { target: { value: 'deriv' } });
		fireEvent.click(screen.getByRole('option', { name: /derive/ }));
		expect(onPrompt).toHaveBeenCalledWith(expect.objectContaining({ command: '/derive', content: 'Derive it' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('says so in place when the prompts fail to load, and loads them again on Try again', async () => {
		vi.mocked(getPrompts).mockRejectedValueOnce(new Error('offline'));
		vi.mocked(getPrompts).mockResolvedValueOnce([{ command: 'summary', content: 'x', title: 'Summary' }] as never);
		wrap(
			<AttachMenu
				onFiles={vi.fn()}
				onWeb={vi.fn()}
				onItem={vi.fn()}
				canUpload
				canWeb
				notesEnabled={false}
				onPrompt={vi.fn()}
			/>
		);
		openMenu('Add to message');
		fireEvent.click(await screen.findByRole('menuitem', { name: /Insert prompt/ }));
		expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load your prompts.");
		expect(screen.queryByText(/No saved prompts yet/)).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('option', { name: /summary/ })).toBeTruthy();
	});

	it('says when there are no prompts, with a way to make one, and when none match', async () => {
		wrap(
			<AttachMenu
				onFiles={vi.fn()}
				onWeb={vi.fn()}
				onItem={vi.fn()}
				canUpload
				canWeb
				notesEnabled={false}
				onPrompt={vi.fn()}
			/>
		);
		openMenu('Add to message');
		fireEvent.click(await screen.findByRole('menuitem', { name: /Insert prompt/ }));
		const link = await screen.findByRole('link', { name: 'Create one in Workspace > Prompts' });
		expect(link.getAttribute('href')).toBe('/workspace/prompts');
		cleanup();
		vi.mocked(getPrompts).mockResolvedValue([{ command: 'summary', content: 'x', title: 'Summary' }] as never);
		wrap(
			<AttachMenu
				onFiles={vi.fn()}
				onWeb={vi.fn()}
				onItem={vi.fn()}
				canUpload
				canWeb
				notesEnabled={false}
				onPrompt={vi.fn()}
			/>
		);
		openMenu('Add to message');
		fireEvent.click(await screen.findByRole('menuitem', { name: /Insert prompt/ }));
		await screen.findByRole('option');
		fireEvent.change(screen.getByRole('textbox', { name: 'Search prompts' }), { target: { value: 'zzz' } });
		expect(screen.getByText('No prompts match “zzz”')).toBeTruthy();
	});
});
