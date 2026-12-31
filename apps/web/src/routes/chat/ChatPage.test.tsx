import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider, useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShellBarHeadingContext, ShellBarSlotContext } from '@/components/layout/ShellBarSlot';
import { TooltipProvider } from '@/components/ui/tooltip';
import { stopTasksByChatId } from '@/lib/apis';
import { getChatById, getChatSubagents, updateChatById } from '@/lib/apis/chats';
import { getFolderById } from '@/lib/apis/folders';
import { getNoteById } from '@/lib/apis/notes';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { useSettingsModalStore } from '@/lib/stores/settingsModalStore';
import { useUIStore } from '@/lib/stores/uiStore';
import { usePageTitleStore } from '@/lib/ui/pageTitle';
import { ChatPage } from './ChatPage';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn() }) }));
const modelsState = vi.hoisted(() => ({ ready: true }));
const MODELS = vi.hoisted((): { id: string; name: string; info?: object }[] => [{ id: 'm1', name: 'Model One' }]);
vi.mock('./useModels', () => ({
	useModels: () => ({ models: modelsState.ready ? MODELS : [], loaded: modelsState.ready, failed: false })
}));
vi.mock('./ChatControls', () => ({
	ChatControls: ({ onParams }: { onParams: (p: Record<string, unknown>) => void }) => (
		<div data-testid="controls-panel">
			<button type="button" onClick={() => onParams({ temperature: 0.5 })}>
				Set the temperature
			</button>
		</div>
	)
}));
const sandbox = vi.hoisted(() => ({ tree: vi.fn(), text: vi.fn() }));
vi.mock('@/lib/apis/sandbox', async (orig) => ({
	...(await orig<object>()),
	getWorkspaceTree: sandbox.tree,
	getWorkspaceFileText: sandbox.text
}));
vi.mock('@/lib/settings/userSettings', () => ({
	useUserSettings: () => ({ settings: {}, update: vi.fn(async () => undefined) })
}));
vi.mock('@/lib/apis/configs', () => ({ getBanners: vi.fn(async () => []) }));
vi.mock('@/lib/apis/tools', () => ({ getTools: vi.fn(async () => []) }));
vi.mock('@/lib/apis/chats', async (orig) => ({
	...(await orig<object>()),
	getChatById: vi.fn(),
	updateChatById: vi.fn(async () => ({})),
	getChatListByFolderId: vi.fn(async () => []),
	getPinnedChatList: vi.fn(async () => []),
	getTagsById: vi.fn(async () => []),
	getChatSubagents: vi.fn(async () => []),
	sendSubagentMessage: vi.fn(async () => 'queued')
}));
// A saved chat asks which of its tasks still run (none here), rather than the network.
vi.mock('@/lib/apis', async (orig) => ({
	...(await orig<object>()),
	stopTasksByChatId: vi.fn(),
	getTaskIdsByChatId: vi.fn(async () => ({ task_ids: [] }))
}));
vi.mock('@/lib/apis/folders', async (orig) => ({ ...(await orig<object>()), getFolderById: vi.fn() }));
vi.mock('@/lib/apis/notes', async (orig) => ({ ...(await orig<object>()), getNoteById: vi.fn() }));

function show() {
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<TooltipProvider>
				<RouterProvider router={createMemoryRouter([{ path: '*', element: <ChatPage /> }])} />
			</TooltipProvider>
		</QueryClientProvider>
	);
}

const section = (name: string) => screen.queryByRole('region', { name });
const openControls = () => fireEvent.click(screen.getByRole('button', { name: /^Controls/ }));

beforeEach(() => {
	sessionStorage.removeItem('subagent-banner-hidden:c1');
	useUIStore.setState({ chatPanel: { open: false, at: null, asked: 0 } });
	useAuthStore.setState({
		status: 'authenticated',
		token: 't',
		user: { id: 'u1', name: 'Ada', role: 'admin' }
	} as never);
});
afterEach(cleanup);

describe('ChatPage header', () => {
	it('toggles Temporary chat on a new chat, its icon changing with it (#1080)', () => {
		show();
		const toggle = screen.getByRole('button', { name: 'Temporary chat' });
		expect(toggle.getAttribute('aria-pressed')).toBe('false');
		expect(screen.getByTestId('temporary-off')).toBeInTheDocument();
		fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-pressed')).toBe('true');
		expect(screen.getByTestId('temporary-on')).toBeInTheDocument();
	});

	it('names a new chat "New chat" in the tab and the phone bar, in sentence case (WRD-1, #1091)', async () => {
		show();
		await waitFor(() => expect(usePageTitleStore.getState().dynamic).toBe('New chat'));
	});

	it('marks its model row as the top of the page, which toasts start below on a phone (FBK-2)', () => {
		show();
		const row = screen.getByRole('button', { name: 'Activity' }).closest('header');
		expect(row?.hasAttribute('data-page-top')).toBe(true);
	});

	it('shows the drop zone while files are dragged over the chat, and clears it on a drop (#1084)', () => {
		show();
		const column = screen.getByRole('textbox', { name: 'Message' }).closest('.isolate') as HTMLElement;
		const drag = (type: 'dragEnter' | 'drop') => {
			const event = createEvent[type](column);
			Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [] } });
			fireEvent(column, event);
		};
		drag('dragEnter');
		expect(screen.getByText('Drop files to attach them to your message')).toBeInTheDocument();
		drag('drop');
		expect(screen.queryByText('Drop files to attach them to your message')).toBeNull();
	});

	it('toggles the chat sidebar from its one button, with no badge or dot on a new chat', () => {
		show();
		const button = screen.getByRole('button', { name: 'Activity' });
		expect(button.getAttribute('aria-pressed')).toBe('false');
		expect(button.querySelector('[data-testid="controls-changed"]')).toBeNull();
		expect(screen.queryByTestId('chat-sidebar-badge')).toBeNull();
		fireEvent.click(button);
		expect(button.getAttribute('aria-pressed')).toBe('true');
		fireEvent.click(button);
		expect(button.getAttribute('aria-pressed')).toBe('false');
		expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
	});

	it('opens Controls from its row in the side panel, with a way back, and closes back to the chat (canvas C2)', () => {
		show();
		fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
		const panel = screen.getByRole('complementary', { name: 'Activity' });
		openControls();
		expect(panel).toContainElement(screen.getByTestId('controls-panel'));
		expect(screen.getByRole('heading', { level: 2, name: 'Controls' })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Back to Activity' }));
		expect(screen.getByRole('heading', { level: 2, name: 'Activity' })).toBeInTheDocument();
		expect(screen.queryByTestId('controls-panel')).toBeNull();
		openControls();
		fireEvent.click(screen.getByRole('button', { name: 'Close activity' }));
		expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
		expect(useUIStore.getState().chatPanel).toMatchObject({ open: false, at: 'controls' });
	});

	it('says what will be here while a new chat has nothing to show, and opens at the summary each time', () => {
		show();
		const button = screen.getByRole('button', { name: 'Activity' });
		fireEvent.click(button);
		expect(screen.getByRole('heading', { name: 'Nothing here yet' })).toBeInTheDocument();
		// Not saved: no files to show either.
		expect(screen.queryAllByRole('region')).toEqual([]);
		openControls();
		fireEvent.click(button);
		fireEvent.click(button);
		expect(screen.getByRole('heading', { level: 2, name: 'Activity' })).toBeInTheDocument();
		expect(screen.queryByTestId('controls-panel')).toBeNull();
	});

	it('opens on Controls from the store, as the Controls shortcut does, and closes from there', () => {
		show();
		act(() => useUIStore.getState().toggleChatControls());
		expect(screen.getByRole('heading', { level: 2, name: 'Controls' })).toBeInTheDocument();
		expect(screen.getByTestId('controls-panel')).toBeInTheDocument();
		act(() => useUIStore.getState().toggleChatControls());
		expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
	});
});

/** Buttons that open chat c1 or c2, as the sidebar does. */
function Go() {
	const navigate = useNavigate();
	return (
		<>
			<button type="button" onClick={() => navigate('/c/c1')}>
				to c1
			</button>
			<button type="button" onClick={() => navigate('/c/c2')}>
				to c2
			</button>
			<button type="button" onClick={() => navigate('/c/c3')}>
				to c3
			</button>
		</>
	);
}

const NOT_FOUND = "We could not find what you're looking for :/";
const Where = () => <div data-testid="where">{useLocation().pathname}</div>;

function showAt(path: string) {
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<TooltipProvider>
				<RouterProvider
					router={createMemoryRouter(
						[
							{ path: '/', element: <Where /> },
							{ path: '/c/:id', element: <ChatPage /> },
							{ path: '/folders/:folderId', element: <ChatPage /> }
						],
						{ initialEntries: [path] }
					)}
				/>
			</TooltipProvider>
		</QueryClientProvider>
	);
}

const SAVED = {
	id: 'c1',
	title: 'Arithmetic',
	chat: {
		title: 'Arithmetic',
		models: ['m1'],
		history: {
			currentId: 'a1',
			messages: {
				u1: { id: 'u1', parentId: null, childrenIds: ['a1'], role: 'user', content: 'What is 2+2?' },
				a1: {
					id: 'a1',
					parentId: 'u1',
					childrenIds: [],
					role: 'assistant',
					content: 'It is 4',
					model: 'm1',
					done: true
				}
			}
		}
	}
};

describe('ChatPage: a saved chat', () => {
	it('shows its title in the header, and a rename there names the tab at once (#928)', async () => {
		vi.mocked(getChatById).mockResolvedValueOnce(SAVED as never);
		showAt('/c/c1');
		const title = await screen.findByRole('button', { name: 'Chat title: Arithmetic. Rename' });
		await waitFor(() => expect(usePageTitleStore.getState().dynamic).toBe('Arithmetic'));
		fireEvent.click(title);
		expect(screen.getByRole('textbox', { name: 'Chat title' })).toBeInTheDocument();
	});

	it('drops a header rename on a chat switch, so a later sidebar rename shows (#928)', async () => {
		vi.mocked(getChatById).mockImplementation(async (_t, chatId) => {
			if (chatId === 'c2')
				return { ...SAVED, id: 'c2', title: 'Other', chat: { ...SAVED.chat, title: 'Other' } } as never;
			return SAVED as never;
		});
		render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<TooltipProvider>
					<RouterProvider
						router={createMemoryRouter(
							[
								{
									element: (
										<>
											<Go />
											<Outlet />
										</>
									),
									children: [{ path: '/c/:id', element: <ChatPage /> }]
								}
							],
							{ initialEntries: ['/c/c1'] }
						)}
					/>
				</TooltipProvider>
			</QueryClientProvider>
		);
		fireEvent.click(await screen.findByRole('button', { name: 'Chat title: Arithmetic. Rename' }));
		const field = screen.getByRole('textbox', { name: 'Chat title' });
		fireEvent.change(field, { target: { value: 'Renamed here' } });
		fireEvent.keyDown(field, { key: 'Enter' });
		await screen.findByRole('button', { name: 'Chat title: Renamed here. Rename' });

		// Renamed again from the sidebar while another chat was open.
		fireEvent.click(screen.getByRole('button', { name: 'to c2' }));
		await screen.findByRole('button', { name: 'Chat title: Other. Rename' });
		vi.mocked(getChatById).mockResolvedValue({
			...SAVED,
			title: 'Renamed in the sidebar',
			chat: { ...SAVED.chat, title: 'Renamed in the sidebar' }
		} as never);
		fireEvent.click(screen.getByRole('button', { name: 'to c1' }));
		expect(await screen.findByRole('button', { name: 'Chat title: Renamed in the sidebar. Rename' })).toBeTruthy();
		vi.mocked(getChatById).mockReset();
	});

	it('marks the sidebar button with a dot while the chat has parameters of its own (#996)', async () => {
		vi.mocked(getChatById).mockResolvedValueOnce({
			...SAVED,
			chat: { ...SAVED.chat, params: { temperature: 0.2 } }
		} as never);
		showAt('/c/c1');
		await screen.findByRole('button', { name: 'Chat title: Arithmetic. Rename' });
		const button = screen.getByRole('button', { name: 'Activity' });
		expect(button.querySelector('[data-testid="controls-changed"]')).not.toBeNull();
		expect(button.getAttribute('aria-description')).toBe('Controls: 1 changed');
	});

	it('offers Jump to latest when scrolled up, which goes back to the end (#929)', async () => {
		vi.mocked(getChatById).mockResolvedValueOnce(SAVED as never);
		showAt('/c/c1');
		const scroller = await screen.findByTestId('chat-messages');
		expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
		Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 3000 });
		Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
		scroller.scrollTop = 1000;
		fireEvent.scroll(scroller);
		fireEvent.click(await screen.findByRole('button', { name: 'Jump to latest' }));
		expect(scroller.scrollTop).toBe(3000);
		expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
	});
});

describe('ChatPage: a chat keeps its own Tools switches', () => {
	// What the server reports for every model by default: all capabilities, web search on by default.
	const meta = { capabilities: { web_search: true, code_interpreter: true }, defaultFeatureIds: ['web_search'] };
	const stored: Record<string, Record<string, unknown>> = {};
	// c1 runs m1, c2 m2, c3 m1 and m2 together (so no one model's defaults); all are u1's but `owner`'s.
	const chatModels: Record<string, string[]> = { c1: ['m1'], c2: ['m2'], c3: ['m1', 'm2'] };
	const owner: Record<string, string> = {};
	const record = (id: string) => ({
		...SAVED,
		id,
		title: id,
		user_id: owner[id] ?? 'u1',
		chat: { ...SAVED.chat, title: id, models: chatModels[id], ...stored[id] }
	});

	beforeEach(() => {
		MODELS.splice(
			0,
			MODELS.length,
			{ id: 'm1', name: 'Model One', info: { meta } } as never,
			{
				id: 'm2',
				name: 'Model Two',
				info: { meta }
			} as never
		);
		useConfigStore.setState({
			config: { features: { enable_web_search: true, enable_code_interpreter: true } }
		} as never);
		for (const k of Object.keys(stored)) delete stored[k];
		for (const k of Object.keys(owner)) delete owner[k];
		vi.mocked(getChatById).mockImplementation(async (_t, id) => record(id) as never);
		vi.mocked(updateChatById).mockImplementation(async (_t, id, chat) => {
			stored[id] = { ...stored[id], ...(chat as object) };
			return record(id) as never;
		});
	});
	afterEach(() => {
		MODELS.splice(0, MODELS.length, { id: 'm1', name: 'Model One' });
		useConfigStore.setState({ config: null } as never);
		vi.mocked(getChatById).mockReset();
		vi.mocked(updateChatById).mockReset();
		vi.mocked(updateChatById).mockImplementation(async () => ({}) as never);
	});

	function showSwitching() {
		render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<TooltipProvider>
					<RouterProvider
						router={createMemoryRouter(
							[
								{
									element: (
										<>
											<Go />
											<Outlet />
										</>
									),
									children: [{ path: '/c/:id', element: <ChatPage /> }]
								}
							],
							{ initialEntries: ['/c/c1'] }
						)}
					/>
				</TooltipProvider>
			</QueryClientProvider>
		);
	}
	const open = async (title: string) =>
		screen.findByRole('button', { name: `Chat title: ${title}. Rename` }, { timeout: 3000 });
	const codeSwitch = async () => {
		fireEvent.keyDown(await screen.findByRole('button', { name: /^Add to message/ }), { key: 'Enter' });
		return screen.findByRole('menuitemcheckbox', { name: 'Code interpreter' });
	};
	const closeMenu = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

	const plus = () => screen.getByRole('button', { name: /^Add to message/, hidden: true });

	it('counts nothing on + until a switch differs from what the chat started with', async () => {
		showSwitching();
		await open('c1');
		const code = await codeSwitch();
		// Web search is this model's default: on, and not counted.
		expect(screen.getByRole('menuitemcheckbox', { name: 'Web search' })).toBeChecked();
		expect(plus()).toHaveAccessibleName('Add to message');
		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Web search' }));
		await waitFor(() => expect(plus()).toHaveAccessibleName('Add to message, 1 changed from the default'));
		fireEvent.click(code);
		await waitFor(() => expect(plus()).toHaveAccessibleName('Add to message, 2 changed from the default'));
	});

	it('counts nothing on an untouched chat of several models, which starts with every switch off', async () => {
		stored.c3 = { features: { web_search: false, image_generation: false, code_interpreter: false }, tool_ids: [] };
		showSwitching();
		await open('c1');
		fireEvent.click(screen.getByRole('button', { name: 'to c3' }));
		await open('c3');
		fireEvent.click(await codeSwitch());
		await waitFor(() => expect(plus()).toHaveAccessibleName('Add to message, 1 changed from the default'));
		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Code interpreter' }));
		await waitFor(() => expect(plus()).toHaveAccessibleName('Add to message'));
	});

	it('saves a switch turned on in a saved chat with the chat', async () => {
		showSwitching();
		await open('c1');
		fireEvent.click(await codeSwitch());
		await waitFor(() =>
			expect(updateChatById).toHaveBeenCalledWith(
				't',
				'c1',
				expect.objectContaining({
					features: { web_search: true, image_generation: false, code_interpreter: true },
					tool_ids: []
				})
			)
		);
	});

	it('still has the code interpreter on after another chat with another model was opened', async () => {
		showSwitching();
		await open('c1');
		fireEvent.click(await codeSwitch());
		closeMenu();
		await waitFor(() => expect(stored.c1).toBeDefined());

		fireEvent.click(screen.getByRole('button', { name: 'to c2' }));
		await open('c2');
		fireEvent.click(screen.getByRole('button', { name: 'to c1' }));
		await open('c1');
		await waitFor(async () => expect((await codeSwitch()).getAttribute('aria-checked')).toBe('true'));
	});

	it('starts a chat with nothing saved from its model’s defaults, not the last chat’s switches', async () => {
		showSwitching();
		await open('c1');
		fireEvent.click(await codeSwitch());
		closeMenu();
		await waitFor(() => expect(stored.c1).toBeDefined());

		fireEvent.click(screen.getByRole('button', { name: 'to c2' }));
		await open('c2');
		await waitFor(async () => expect((await codeSwitch()).getAttribute('aria-checked')).toBe('false'));
		expect(screen.getByRole('menuitemcheckbox', { name: 'Web search' }).getAttribute('aria-checked')).toBe('true');
		expect(stored.c2).toBeUndefined();
	});

	it('starts a chat of several models with nothing saved with every switch off, not with the last chat’s', async () => {
		showSwitching();
		await open('c1');
		fireEvent.click(await codeSwitch());
		closeMenu();
		await waitFor(() => expect(stored.c1).toBeDefined());

		fireEvent.click(screen.getByRole('button', { name: 'to c3' }));
		await open('c3');
		await waitFor(async () => expect((await codeSwitch()).getAttribute('aria-checked')).toBe('false'));
		expect(screen.getByRole('menuitemcheckbox', { name: 'Web search' }).getAttribute('aria-checked')).toBe('false');
		expect(stored.c3).toBeUndefined();
	});

	it('changes the switches of a chat someone else owns on this page only', async () => {
		owner.c1 = 'u2';
		showSwitching();
		await open('c1');
		const code = await codeSwitch();
		fireEvent.click(code);
		await waitFor(() => expect(code.getAttribute('aria-checked')).toBe('true'));
		expect(updateChatById).not.toHaveBeenCalled();
	});

	it('says so and puts the switch back when the switches could not be saved', async () => {
		vi.mocked(updateChatById).mockRejectedValue(new Error('offline'));
		showSwitching();
		await open('c1');
		const code = await codeSwitch();
		fireEvent.click(code);
		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith('The Tools switches could not be saved', expect.anything())
		);
		await waitFor(() => expect(code.getAttribute('aria-checked')).toBe('false'));
	});
});

describe('ChatPage on a phone (#1091)', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('has no header row of its own: its buttons and its name over the model picker go in the app bar', () => {
		vi.stubGlobal(
			'matchMedia',
			vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
		);
		const slot = document.createElement('div');
		const heading = document.createElement('div');
		const claim = vi.fn();
		document.body.append(slot, heading);
		render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<TooltipProvider>
					<ShellBarHeadingContext.Provider value={{ element: heading, claim }}>
						<ShellBarSlotContext.Provider value={slot}>
							<RouterProvider router={createMemoryRouter([{ path: '*', element: <ChatPage /> }])} />
						</ShellBarSlotContext.Provider>
					</ShellBarHeadingContext.Provider>
				</TooltipProvider>
			</QueryClientProvider>
		);
		expect(document.querySelector('header[data-page-top]')).toBeNull();
		// New chat and Activity are in the menu, on a chat not saved yet too.
		expect(slot).toContainElement(screen.getByRole('button', { name: 'Chat menu' }));
		expect(screen.queryByRole('button', { name: 'Activity' })).toBeNull();
		expect(slot).toContainElement(screen.getByRole('button', { name: 'Temporary chat' }));
		const picker = screen.getByRole('button', { name: /^Model:.*New chat$/ });
		expect(heading).toContainElement(picker);
		expect(picker).toHaveTextContent('New chat');
		expect(claim).toHaveBeenLastCalledWith(true);
		// The message box is one row: everything else it offers is behind one button.
		expect(screen.getByRole('button', { name: /^Add to message/ })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Attach' })).toBeNull();
		expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Message');
		expect(document.getElementById('model-selector-model-button')).toBeNull();
		cleanup();
		expect(claim).toHaveBeenLastCalledWith(false);
		slot.remove();
		heading.remove();
	});
});

describe('ChatPage: a link to something that is not there (NAV-3, #953)', () => {
	it('says a missing chat no longer exists, in place, and offers the ways onward', async () => {
		vi.mocked(getChatById).mockRejectedValueOnce(NOT_FOUND);
		showAt('/c/gone');

		expect(await screen.findByRole('heading', { level: 2, name: 'This chat no longer exists.' })).toBeInTheDocument();
		expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
		expect(usePageTitleStore.getState().dynamic).toBe('Chat not found');

		fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
		expect(useUIStore.getState().searchOpen).toBe(true);
		fireEvent.click(screen.getByRole('button', { name: 'Archived chats' }));
		expect(useSettingsModalStore.getState()).toMatchObject({ open: true, requestedTab: 'archived_chats' });
		fireEvent.click(screen.getByRole('link', { name: 'New chat' }));
		expect(screen.getByTestId('where').textContent).toBe('/');
	});

	it('offers to try again when the chat failed to load, keeping the page (STA-4)', async () => {
		vi.mocked(getChatById).mockRejectedValueOnce('Database is locked');
		showAt('/c/c1');
		expect(await screen.findByText("Couldn't load this chat")).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
	});

	it('says a missing folder no longer exists, as the page heading, with no toast', async () => {
		vi.mocked(getFolderById).mockRejectedValueOnce(NOT_FOUND);
		showAt('/folders/gone');
		expect(await screen.findByRole('heading', { level: 1, name: 'This folder no longer exists.' })).toBeInTheDocument();
		expect(usePageTitleStore.getState().dynamic).toBe('Folder not found');
		expect(screen.queryByTestId('where')).toBeNull();
	});

	it('offers to try again when the folder failed to load', async () => {
		vi.mocked(getFolderById).mockRejectedValueOnce('Database is locked');
		showAt('/folders/f1');
		expect(await screen.findByText("Couldn't load this folder")).toBeInTheDocument();
	});
});

describe('ChatPage: a folder’s page (#998)', () => {
	it('is headed by the folder, once, names the tab after it, and says where a new chat goes', async () => {
		vi.mocked(getFolderById).mockResolvedValueOnce({ id: 'f1', name: 'Statistics', data: {} });
		showAt('/folders/f1');
		expect(await screen.findByRole('heading', { level: 1, name: 'Statistics' })).toBeInTheDocument();
		expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
		await waitFor(() => expect(usePageTitleStore.getState().dynamic).toBe('Statistics'));
		expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'New chat in Statistics');
		expect(screen.queryByTestId('chat-folder')).toBeNull();
	});
});

/** The new-chat page at `entry`, with the URL and navigation state it ends up with shown. */
function Probe() {
	const { search, state } = useLocation();
	return <div data-testid="probe">{JSON.stringify({ search, state })}</div>;
}
function showNewChat(entry: string | { pathname: string; search: string; state: unknown }) {
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<TooltipProvider>
				<RouterProvider
					router={createMemoryRouter(
						[
							{
								element: (
									<>
										<Probe />
										<Outlet />
									</>
								),
								children: [{ path: '/', element: <ChatPage /> }]
							}
						],
						{ initialEntries: [entry] }
					)}
				/>
			</TooltipProvider>
		</QueryClientProvider>
	);
}

describe('ChatPage: ?note=<id> (#1135)', () => {
	const NOTE = { id: 'n1', title: 'Study plan', data: { content: { md: 'Week 1' } } };
	const notes = (on: boolean) => useConfigStore.setState({ config: { features: { enable_notes: on } } } as never);
	afterEach(() => {
		useConfigStore.setState({ config: null } as never);
		vi.clearAllMocks();
	});

	it('attaches the note as Attach notes does, and takes the parameter out of the URL', async () => {
		notes(true);
		vi.mocked(getNoteById).mockResolvedValue(NOTE as never);
		showNewChat('/?note=n1');
		expect(await screen.findByRole('button', { name: 'Remove Study plan' })).toBeInTheDocument();
		expect(getNoteById).toHaveBeenCalledWith('t', 'n1');
		await waitFor(() => expect(screen.getByTestId('probe').textContent).not.toContain('note='));
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('says so, and attaches nothing, when the note is gone or cannot be read (FBK-4)', async () => {
		notes(true);
		vi.mocked(getNoteById).mockRejectedValue('We could not find what you are looking for');
		showNewChat('/?note=gone');
		await waitFor(() =>
			expect(toast.error).toHaveBeenCalledWith(
				"Couldn't attach the note. It may have been deleted, or you may not have access to it.",
				expect.anything()
			)
		);
		expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
		await waitFor(() => expect(screen.getByTestId('probe').textContent).not.toContain('note='));
	});

	it('ignores the parameter where notes are off', async () => {
		notes(false);
		showNewChat('/?note=n1');
		await screen.findByRole('textbox', { name: 'Message' });
		expect(getNoteById).not.toHaveBeenCalled();
		expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('keeps the quoted draft until the models are in, then puts it in the box once', async () => {
		notes(true);
		modelsState.ready = false;
		vi.mocked(getNoteById).mockResolvedValue(NOTE as never);
		showNewChat({ pathname: '/', search: '?note=n1', state: { draft: '> a\n\nExplain this.' } });
		const box = (await screen.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement;
		await screen.findByRole('button', { name: 'Remove Study plan' });
		expect(box.value).toBe('');
		modelsState.ready = true;
		// Any render of the page lets it see the models.
		fireEvent.click(screen.getByRole('button', { name: 'Temporary chat' }));
		await waitFor(() => expect(box.value).toBe('> a\n\nExplain this.'));
		fireEvent.change(box, { target: { value: 'mine' } });
		fireEvent.click(screen.getByRole('button', { name: 'Temporary chat' }));
		expect(box.value).toBe('mine');
		modelsState.ready = true;
	});

	it('only drops the parameter on a saved chat, attaching nothing', async () => {
		notes(true);
		vi.mocked(getChatById).mockResolvedValueOnce(SAVED as never);
		render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<TooltipProvider>
					<RouterProvider
						router={createMemoryRouter(
							[
								{
									element: (
										<>
											<Probe />
											<Outlet />
										</>
									),
									children: [{ path: '/c/:id', element: <ChatPage /> }]
								}
							],
							{ initialEntries: ['/c/c1?note=n1'] }
						)}
					/>
				</TooltipProvider>
			</QueryClientProvider>
		);
		await waitFor(() => expect(screen.getByTestId('probe').textContent).not.toContain('note='));
		await screen.findByRole('button', { name: 'Chat title: Arithmetic. Rename' });
		expect(getNoteById).not.toHaveBeenCalled();
		expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
	});

	it('starts the composer from the quoted selection in the navigation state, once, and clears the state', async () => {
		notes(true);
		vi.mocked(getNoteById).mockResolvedValue(NOTE as never);
		showNewChat({ pathname: '/', search: '?note=n1', state: { draft: '> a\n> b\n\nExplain this.' } });
		const box = (await screen.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement;
		await waitFor(() => expect(box.value).toBe('> a\n> b\n\nExplain this.'));
		expect(await screen.findByRole('button', { name: 'Remove Study plan' })).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByTestId('probe').textContent).toBe(JSON.stringify({ search: '', state: null }))
		);
	});
});

describe('ChatPage: sub-agents (docs/plans/chat-visibility.md, Phase 3)', () => {
	const row = (id: string, state: string) => ({
		id,
		title: `Sub-agent: Task ${id}`,
		task: `Task ${id}`,
		mode: 'foreground',
		state,
		started_at: Math.floor(Date.now() / 1000) - 60,
		duration: 60,
		context: null,
		last_step: null
	});
	afterEach(() => vi.mocked(getChatSubagents).mockResolvedValue([]));

	it('counts the running ones on the button, and the first time opens the sidebar on Agents, Controls a tab of it', async () => {
		vi.mocked(getChatById).mockResolvedValue(SAVED as never);
		vi.mocked(getChatSubagents).mockResolvedValue([row('s2', 'running'), row('s1', 'done')]);
		showAt('/c/c1');
		const button = await screen.findByRole('button', { name: '1 agent running' });
		expect(screen.getByTestId('chat-sidebar-badge')).toHaveTextContent('1');
		expect(button.classList.contains('tabular-nums')).toBe(true);
		fireEvent.click(button);
		expect(button.getAttribute('aria-pressed')).toBe('true');
		const panel = screen.getByRole('complementary', { name: 'Activity' });
		expect(section('Agents')).toHaveTextContent('1 running');
		expect(panel).toContainElement(screen.getByRole('button', { name: /^Task s2/ }));
		// No plan and nothing measured: those sections are left out. Code cannot run here, so neither is there Files.
		expect(screen.getAllByRole('region').map((r) => r.querySelector('h3')?.textContent)).toEqual(['Agents']);
		// Controls is in the same panel (CNV-2).
		openControls();
		expect(panel).toContainElement(screen.getByTestId('controls-panel'));
		expect(screen.getAllByRole('complementary', { name: 'Activity' })).toHaveLength(1);
	});

	it("says so when a sub-agent couldn't be stopped, and keeps its Stop", async () => {
		vi.mocked(getChatById).mockResolvedValue(SAVED as never);
		vi.mocked(getChatSubagents).mockResolvedValue([row('s2', 'running')]);
		vi.mocked(stopTasksByChatId).mockRejectedValueOnce('Task not found');
		showAt('/c/c1');
		fireEvent.click(await screen.findByRole('button', { name: '1 agent running' }));
		const stop = screen.getByRole('button', { name: 'Stop Task s2' });
		fireEvent.click(stop);
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't stop the sub-agent", expect.anything()));
		expect(stopTasksByChatId).toHaveBeenCalledWith('t', 's2');
		await waitFor(() => expect(stop).not.toBeDisabled());
	});

	it('offers the panel when the list failed to load, which says so with Try again (STA-4)', async () => {
		vi.mocked(getChatById).mockResolvedValue(SAVED as never);
		vi.mocked(getChatSubagents)
			.mockRejectedValueOnce('Server error')
			.mockResolvedValueOnce([row('s1', 'done')]);
		useUIStore.setState({ chatPanel: { open: false, at: null, asked: 0 } });
		showAt('/c/c1');
		fireEvent.click(await screen.findByRole('button', { name: 'Activity' }));
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the sub-agents");
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('button', { name: /^Task s1/ })).toBeInTheDocument();
	});

	it('counts nothing when the list is not there for this account (an admin in another chat)', async () => {
		vi.mocked(getChatById).mockResolvedValue(SAVED as never);
		vi.mocked(getChatSubagents).mockRejectedValueOnce("We could not find what you're looking for :/");
		showAt('/c/c1');
		await screen.findByRole('button', { name: 'Activity' });
		await waitFor(() => expect(getChatSubagents).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.queryByTestId('chat-sidebar-badge')).toBeNull();
	});

	it('reads "Activity" with no badge once none runs, as on a chat without any', async () => {
		vi.mocked(getChatById).mockImplementation(async (_t, chatId) =>
			chatId === 'c2' ? ({ ...SAVED, id: 'c2' } as never) : (SAVED as never)
		);
		vi.mocked(getChatSubagents).mockImplementation(async (_t, chatId) =>
			chatId === 'c1' ? [row('s1', 'done'), row('s0', 'cancelled')] : []
		);
		showAt('/c/c1');
		await waitFor(() => expect(getChatSubagents).toHaveBeenCalledWith('t', 'c1'));
		expect(await screen.findByRole('button', { name: 'Activity' })).toBeInTheDocument();
		expect(screen.queryByTestId('chat-sidebar-badge')).toBeNull();
		cleanup();
		showAt('/c/c2');
		await screen.findByRole('button', { name: 'Activity' });
		await waitFor(() => expect(getChatSubagents).toHaveBeenCalledWith('t', 'c2'));
		expect(screen.queryByTestId('chat-sidebar-badge')).toBeNull();
	});

	it("shows a sub-agent's chat whose it is, with a link back, and that the parent is not told once it ends", async () => {
		vi.mocked(getChatById).mockImplementation(async (_t, chatId) =>
			chatId === 'p1'
				? ({ ...SAVED, id: 'p1', title: 'Survey analysis' } as never)
				: ({
						...SAVED,
						id: 'c1',
						meta: { internal: true, type: 'subagent', parent_chat_id: 'p1', mode: 'background' }
					} as never)
		);
		showAt('/c/c1');
		const banner = await screen.findByTestId('subagent-banner');
		const link = await screen.findByRole('link', { name: 'Survey analysis' });
		expect(link.getAttribute('href')).toBe('/c/p1');
		expect(banner.textContent).toContain('Sub-agent of Survey analysis.');
		expect(banner.textContent).toContain('Its parent chat is not told about messages you send here.');
	});

	it('puts the note just above the message box, and its close button hides it in that chat for the session', async () => {
		const subagentChat = (id: string) =>
			({ ...SAVED, id, meta: { internal: true, type: 'subagent', parent_chat_id: 'p1' } }) as never;
		vi.mocked(getChatById).mockImplementation(async (_t, chatId) =>
			chatId === 'p1' ? ({ ...SAVED, id: 'p1', title: 'Survey analysis' } as never) : subagentChat(chatId)
		);
		showAt('/c/c1');
		const banner = await screen.findByTestId('subagent-banner');
		// Below the conversation, right above the message box.
		const box = screen.getByRole('textbox');
		expect(banner.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		const question = await screen.findByText('What is 2+2?');
		expect(question.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		fireEvent.click(within(banner).getByRole('button', { name: 'Close the sub-agent note' }));
		expect(screen.queryByTestId('subagent-banner')).toBeNull();
		expect(document.activeElement).toBe(box);

		// Closed stays closed when the chat opens again in this session; another sub-agent's chat still has its note.
		cleanup();
		showAt('/c/c1');
		await screen.findByRole('button', { name: 'Activity' });
		await waitFor(() => expect(getChatById).toHaveBeenCalledWith('t', 'c1'));
		expect(screen.queryByTestId('subagent-banner')).toBeNull();
		cleanup();
		showAt('/c/c2');
		expect(await screen.findByTestId('subagent-banner')).toBeInTheDocument();
	});

	it('names the parent "its parent chat" when its title cannot be read', async () => {
		vi.mocked(getChatById).mockImplementation(async (_t, chatId) => {
			if (chatId === 'p1') throw new Error('gone');
			return { ...SAVED, id: 'c1', meta: { type: 'subagent', parent_chat_id: 'p1' } } as never;
		});
		showAt('/c/c1');
		const banner = await screen.findByTestId('subagent-banner');
		await waitFor(() => expect(banner.textContent).toContain('Sub-agent of its parent chat.'));
	});
});

describe('ChatPage: the chat sidebar (docs/plans/chat-sidebar.md)', () => {
	const READING = {
		used: 20000,
		estimated: 20000,
		measured: true,
		window: 65536,
		threshold: 52000,
		breakdown: { system: 2000, tools: 6000, messages: 12000 }
	};
	const withA1 = (extra: Record<string, unknown>, top: Record<string, unknown> = {}) => ({
		...SAVED,
		...top,
		chat: {
			...SAVED.chat,
			history: {
				...SAVED.chat.history,
				messages: { ...SAVED.chat.history.messages, a1: { ...SAVED.chat.history.messages.a1, ...extra } }
			}
		}
	});
	const codeOn = () => useConfigStore.setState({ config: { features: { enable_code_interpreter: true } } } as never);
	afterEach(() => {
		vi.mocked(getChatById).mockReset();
		vi.mocked(getChatSubagents).mockResolvedValue([]);
		useConfigStore.setState({ config: null } as never);
		sandbox.tree.mockReset();
		sandbox.text.mockReset();
	});

	it("opens on Context from the meter under the message box, with the reading's breakdown", async () => {
		vi.mocked(getChatById).mockResolvedValue(withA1({ context: READING }) as never);
		showAt('/c/c1');
		const meter = await screen.findByRole('button', { name: 'Context: 38% used' });
		fireEvent.click(meter);
		expect(section('Context')).toContainElement(screen.getByTestId('context-breakdown'));
		expect(screen.getByTestId('context-breakdown')).toHaveTextContent('20,000 of 52,000 tokens (38%)');
		expect(useUIStore.getState().chatPanel).toMatchObject({ open: true, at: 'context' });
	});

	it('shows in Plan a step left in progress as to do while no reply runs', async () => {
		vi.mocked(getChatById).mockResolvedValue(
			withA1({}, { tasks: [{ id: '1', content: 'Fit the model', status: 'in_progress' }] }) as never
		);
		showAt('/c/c1');
		await screen.findByRole('button', { name: 'Chat title: Arithmetic. Rename' });
		fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
		const panel = screen.getByRole('complementary', { name: 'Activity' });
		const step = await within(panel).findByRole('listitem');
		expect(step.dataset.status).toBe('pending');
		expect(step).toHaveTextContent('To do: Fit the model');
	});

	it("opens a sub-agent's chat from its row, and lists again once one was stopped", async () => {
		vi.mocked(getChatById).mockResolvedValue(SAVED as never);
		const running = {
			id: 's2',
			title: 'Sub-agent: Task s2',
			task: 'Task s2',
			mode: 'foreground',
			state: 'running',
			started_at: Math.floor(Date.now() / 1000) - 60,
			duration: 60,
			context: null,
			last_step: null
		};
		vi.mocked(getChatSubagents).mockResolvedValue([running]);
		vi.mocked(stopTasksByChatId).mockResolvedValueOnce(undefined as never);
		showAt('/c/c1');
		fireEvent.click(await screen.findByRole('button', { name: '1 agent running' }));
		const lists = vi.mocked(getChatSubagents).mock.calls.length;
		fireEvent.click(screen.getByRole('button', { name: 'Stop Task s2' }));
		await waitFor(() => expect(vi.mocked(getChatSubagents).mock.calls.length).toBeGreaterThan(lists));
		expect(stopTasksByChatId).toHaveBeenCalledWith('t', 's2');
		fireEvent.click(screen.getByRole('button', { name: /^Task s2/ }));
		await waitFor(() => expect(useUIStore.getState().chatPanel.open).toBe(false));
	});

	it('lists the files only when asked, since listing may start the sandbox, and not again in another chat', async () => {
		codeOn();
		sandbox.tree.mockResolvedValue({
			path: '/workspace',
			entries: [{ name: 'fit.py', kind: 'file', size: 120, mtime: 0 }],
			truncated: false
		});
		vi.mocked(getChatById).mockImplementation(async (_t, chatId) =>
			chatId === 'c2'
				? ({ ...SAVED, id: 'c2', title: 'Other', chat: { ...SAVED.chat, title: 'Other' } } as never)
				: (SAVED as never)
		);
		render(
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<TooltipProvider>
					<RouterProvider
						router={createMemoryRouter(
							[
								{
									element: (
										<>
											<Go />
											<Outlet />
										</>
									),
									children: [{ path: '/c/:id', element: <ChatPage /> }]
								}
							],
							{ initialEntries: ['/c/c1'] }
						)}
					/>
				</TooltipProvider>
			</QueryClientProvider>
		);
		await screen.findByRole('button', { name: 'Chat title: Arithmetic. Rename' });
		const button = screen.getByRole('button', { name: 'Activity' });
		fireEvent.click(button);
		expect(section('Files')).toBeInTheDocument();
		expect(sandbox.tree).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: /^Show files/ }));
		expect(await screen.findByRole('button', { name: /^fit\.py/ })).toBeInTheDocument();
		// Closed and opened again, the list is still there and is not asked for again.
		fireEvent.click(button);
		fireEvent.click(button);
		expect(screen.getByRole('button', { name: /^fit\.py/ })).toBeInTheDocument();
		expect(sandbox.tree).toHaveBeenCalledTimes(1);
		// Another chat asks for itself, and so does this one on coming back.
		for (const [to, title] of [
			['to c2', 'Other'],
			['to c1', 'Arithmetic']
		] as const) {
			fireEvent.click(screen.getByRole('button', { name: to }));
			await screen.findByRole('button', { name: `Chat title: ${title}. Rename` });
			fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
			expect(screen.getByRole('button', { name: /^Show files/ })).toBeInTheDocument();
			expect(sandbox.tree).toHaveBeenCalledTimes(1);
		}
	});

	it("keeps Controls' changes on the chat: the button's dot then says so", async () => {
		vi.mocked(getChatById).mockResolvedValue(SAVED as never);
		useUIStore.setState({ chatPanel: { open: false, at: 'controls', asked: 1 } });
		showAt('/c/c1');
		await screen.findByRole('button', { name: 'Chat title: Arithmetic. Rename' });
		const button = screen.getByRole('button', { name: 'Activity' });
		expect(button.getAttribute('aria-description')).toBeNull();
		act(() => useUIStore.getState().toggleChatControls());
		fireEvent.click(screen.getByRole('button', { name: 'Set the temperature' }));
		expect(button.getAttribute('aria-description')).toBe('Controls: 1 changed');
	});

	it('closes a sidebar left open when the page opens on the canvas, and Back to files reopens it on Files', async () => {
		codeOn();
		sandbox.text.mockResolvedValue({ text: 'print("fit")', truncated: false });
		sandbox.tree.mockResolvedValue({
			path: '/workspace',
			entries: [{ name: 'fit.py', kind: 'file', size: 120, mtime: 0 }],
			truncated: false
		});
		vi.mocked(getChatById).mockResolvedValue(SAVED as never);
		useUIStore.setState({ chatPanel: { open: true, at: 'controls', asked: 1 } });
		showAt('/c/c1?canvas=ws:/workspace/fit.py');
		await waitFor(() => expect(useUIStore.getState().chatPanel.open).toBe(false));
		expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
		fireEvent.click(await screen.findByRole('button', { name: 'Back to files' }));
		await waitFor(() => expect(useUIStore.getState().chatPanel).toMatchObject({ open: true, at: 'files' }));
		expect(section('Files')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Back to files' })).toBeNull();
		// A file on Files opens in the canvas again, which takes the panel.
		fireEvent.click(await screen.findByRole('button', { name: /^fit\.py/ }));
		expect(await screen.findByRole('button', { name: 'Back to files' })).toBeInTheDocument();
		expect(useUIStore.getState().chatPanel.open).toBe(false);
	});

	it('closes the canvas when the sidebar opens over it (one occupant, CNV-2)', async () => {
		codeOn();
		sandbox.text.mockResolvedValue({ text: 'print("fit")', truncated: false });
		vi.mocked(getChatById).mockResolvedValue(SAVED as never);
		showAt('/c/c1?canvas=ws:/workspace/fit.py');
		await screen.findByRole('button', { name: 'Back to files' });
		act(() => useUIStore.getState().toggleChatControls());
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Back to files' })).toBeNull());
		expect(screen.getByRole('complementary', { name: 'Activity' })).toBeInTheDocument();
	});
});
