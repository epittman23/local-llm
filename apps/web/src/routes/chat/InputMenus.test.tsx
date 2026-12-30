// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPrompts } from '@/lib/apis/prompts';
import { AttachMenu, IntegrationsMenu } from './InputMenus';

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
		openMenu('Attach');
		fireEvent.click(await screen.findByRole('menuitem', { name: /Attach knowledge/ }));
		const option = await screen.findByRole('option', { name: /Handbook/ });
		fireEvent.click(option);
		expect(onItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'kb1', type: 'collection' }));
		await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
	});

	it('says so when nothing matches', async () => {
		wrap(<AttachMenu onFiles={vi.fn()} onWeb={vi.fn()} onItem={vi.fn()} canUpload canWeb notesEnabled />);
		openMenu('Attach');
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
		openMenu('Attach');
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

describe('IntegrationsMenu (the Tools menu, #1083)', () => {
	const props = {
		tools: [],
		toolIds: [],
		onToolIds: vi.fn(),
		buttons: { webSearch: true, imageGeneration: false, codeInterpreter: false },
		toggles: { webSearch: true, imageGeneration: false, codeInterpreter: false }
	};

	it('shows a button for each feature that is on, which turns it off', () => {
		const onToggles = vi.fn();
		wrap(<IntegrationsMenu {...props} onToggles={onToggles} />);
		fireEvent.click(screen.getByRole('button', { name: 'Web search (on)' }));
		expect(onToggles).toHaveBeenCalledExactlyOnceWith({
			webSearch: false,
			imageGeneration: false,
			codeInterpreter: false
		});
	});

	it('shows no such button for a feature that is off', () => {
		wrap(<IntegrationsMenu {...props} toggles={{ ...props.toggles, webSearch: false }} onToggles={vi.fn()} />);
		expect(screen.queryByRole('button', { name: 'Web search (on)' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Tools' })).toBeTruthy();
	});

	it('counts what is on, tools and switched-on features, on the Tools button', () => {
		wrap(<IntegrationsMenu {...props} tools={[{ id: 't1', name: 'Calc' }]} toolIds={['t1']} onToggles={vi.fn()} />);
		expect(screen.getByRole('button', { name: 'Tools (2 on)' }).textContent).toBe('2');
	});
});

describe('AttachMenu Insert prompt (docs/plans/skills.md, Phase 1)', () => {
	afterEach(() => vi.mocked(getPrompts).mockResolvedValue([]));

	it('is left out when nothing takes a prompt', async () => {
		wrap(<AttachMenu onFiles={vi.fn()} onWeb={vi.fn()} onItem={vi.fn()} canUpload canWeb notesEnabled={false} />);
		openMenu('Attach');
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
		openMenu('Attach');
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
		openMenu('Attach');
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
		openMenu('Attach');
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
		openMenu('Attach');
		fireEvent.click(await screen.findByRole('menuitem', { name: /Insert prompt/ }));
		await screen.findByRole('option');
		fireEvent.change(screen.getByRole('textbox', { name: 'Search prompts' }), { target: { value: 'zzz' } });
		expect(screen.getByText('No prompts match “zzz”')).toBeTruthy();
	});
});
