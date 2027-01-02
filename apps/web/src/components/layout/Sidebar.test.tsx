import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { useSettingsModalStore } from '@/lib/stores/settingsModalStore';
import { useUIStore } from '@/lib/stores/uiStore';
import { SidebarContent, SidebarRail } from './Sidebar';

vi.mock('@/routes/chat/sidebar/ChatList', () => ({ ChatList: () => <div /> }));
vi.mock('@/routes/channels/SidebarChannels', () => ({ SidebarChannels: () => <div /> }));
vi.mock('@/routes/notes/SidebarPinnedNotes', () => ({ SidebarPinnedNotes: () => <div /> }));
const account = vi.hoisted(() => ({
	update: vi.fn(),
	settings: null as Record<string, unknown> | null
}));
vi.mock('@/lib/settings/userSettings', () => ({
	useUserSettings: () => ({ settings: account.settings, update: account.update })
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError } }));

beforeEach(() => {
	useAuthStore.setState({
		status: 'authenticated',
		token: 't',
		user: { id: 'u1', name: 'Ada', role: 'user' }
	} as never);
	useUIStore.setState({ searchOpen: false } as never);
	account.update.mockReset().mockResolvedValue({});
	toastError.mockReset();
	account.settings = null;
	localStorage.removeItem('sidebarRows');
});
afterEach(cleanup);

const ALL = {
	name: 'local-llm',
	version: '0',
	features: { enable_notes: true, enable_calendar: true, enable_automations: true }
} as never;
const asAdmin = () => {
	useAuthStore.setState({ user: { id: 'u1', name: 'Ada', role: 'admin' } } as never);
	useConfigStore.setState({ config: ALL });
};
const rowNames = () =>
	within(screen.getByRole('list', { name: 'Pages' }))
		.getAllByRole('listitem')
		.map((li) => li.textContent);

function show(props: { showCollapseToggle?: boolean; onNavigate?: () => void } = {}, path = '/') {
	return render(
		<TooltipProvider>
			<MemoryRouter initialEntries={[path]}>
				<SidebarContent {...props} />
			</MemoryRouter>
		</TooltipProvider>
	);
}

/** Opens a Radix menu the way a mouse does (jsdom has no pointer capture). */
function press(el: HTMLElement) {
	fireEvent.pointerDown(el, { button: 0, ctrlKey: false, pointerType: 'mouse' });
}

describe('SidebarContent Search', () => {
	it('opens the chat search when the Search button is pressed', () => {
		show();
		expect(useUIStore.getState().searchOpen).toBe(false);
		fireEvent.click(screen.getByRole('button', { name: 'Search' }));
		expect(useUIStore.getState().searchOpen).toBe(true);
	});
});

describe('SidebarContent landmark', () => {
	it('is the Main navigation, headed by the instance name (A11Y-3, WRD-3)', () => {
		useConfigStore.setState({ config: { name: 'local-llm', version: '0' } });
		show();
		const nav = screen.getByRole('navigation', { name: 'Main' });
		expect(nav).toHaveTextContent('local-llm');
		expect(screen.getAllByRole('navigation')).toHaveLength(1);
		// The mark beside the name is decorative there: the name is the text (#1065).
		expect(nav.querySelector('[data-slot="app-mark"]')?.getAttribute('aria-hidden')).toBe('true');
		useConfigStore.setState({ config: null });
	});
});

describe('SidebarContent layout', () => {
	it('scrolls only the chat list, inside itself and never sideways (#903, #904, LAY-7)', () => {
		const { container } = show();
		const nav = screen.getByRole('navigation', { name: 'Main' });
		expect(nav.className).toContain('h-full');
		expect(nav.className).toContain('min-h-0');
		const list = container.querySelector('[data-slot="sidebar-list"]') as HTMLElement;
		expect(list.className).toContain('min-h-0');
		expect(list.className).toContain('flex-1');
		expect(list.className).toContain('overflow-y-auto');
		expect(list.className).toContain('overflow-x-hidden');
		// The rows sit before the lists and the user row after them, outside what scrolls.
		const rows = screen.getByRole('list', { name: 'Pages' });
		expect(list.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
		expect(list.contains(rows)).toBe(false);
		expect(list.contains(screen.getByRole('button', { name: /Ada/ }))).toBe(false);
		// On touch and on a short screen the rows scroll with the lists instead.
		expect(list.className).toContain('pointer-coarse:overflow-visible');
		expect(list.parentElement?.className).toContain('pointer-coarse:overflow-y-auto');
	});

	it('puts New chat and Search first, in sentence case (TYP-7)', () => {
		show();
		const newChat = screen.getByRole('link', { name: 'New chat' });
		expect(newChat.getAttribute('href')).toBe('/');
		expect(screen.queryByText('New Chat')).toBeNull();
	});

	it('starts with the default rows, the rest in More with Customize sidebar', async () => {
		asAdmin();
		show();
		expect(rowNames()).toEqual([
			'New chat',
			'Search',
			'Workspace',
			'Notes',
			'Automations',
			'Benchmarks',
			'Server',
			'More'
		]);
		press(screen.getByRole('button', { name: 'More' }));
		expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent?.trim())).toEqual([
			'Home',
			'Calendar',
			'Playground',
			'Admin',
			'Customize sidebar'
		]);
		useConfigStore.setState({ config: null });
	});

	it('leaves out what the account may not open, and closes the drawer when a row or an item of More is chosen', async () => {
		show();
		expect(rowNames()).not.toContain('Benchmarks');
		expect(rowNames()).not.toContain('Server');
		cleanup();
		asAdmin();
		const onNavigate = vi.fn();
		show({ onNavigate });
		fireEvent.click(screen.getByRole('link', { name: 'Notes' }));
		expect(onNavigate).toHaveBeenCalledTimes(1);
		press(screen.getByRole('button', { name: 'More' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Calendar' }));
		expect(onNavigate).toHaveBeenCalledTimes(2);
		useConfigStore.setState({ config: null });
	});

	it("shows the account's own rows in its order, and the last ones seen until the settings load", () => {
		asAdmin();
		account.settings = {
			sidebarRows: [
				{ id: 'home', shown: true },
				{ id: 'search', shown: false },
				{ id: 'notes', shown: true }
			]
		};
		show();
		expect(rowNames()).toEqual(['New chat', 'Home', 'Notes', 'More']);
		cleanup();
		account.settings = null;
		show();
		expect(rowNames()).toEqual(['New chat', 'Home', 'Notes', 'More']);
		// Another account in the same browser does not get them.
		cleanup();
		useAuthStore.setState({ user: { id: 'u2', name: 'Bo', role: 'admin' } } as never);
		show();
		expect(rowNames()).toContain('Search');
		useConfigStore.setState({ config: null });
	});

	it('marks the row that is open, or More when it is in there', () => {
		show({}, '/workspace/models');
		const link = screen.getByRole('link', { name: 'Workspace' });
		expect(link).toHaveAttribute('aria-current', 'page');
		expect(link.className.split(' ')).toContain('aria-[current=page]:bg-surface-3');
		expect(screen.getByRole('link', { name: 'New chat' })).not.toHaveAttribute('aria-current');
		expect(screen.getByRole('button', { name: 'More' }).className.split(' ')).not.toContain('bg-surface-3');
		cleanup();
		show({}, '/home');
		expect(screen.getByRole('button', { name: 'More' }).className.split(' ')).toContain('bg-surface-3');
	});

	it('closes the sidebar from its header when asked to offer that, remembering it', () => {
		useUIStore.setState({ sidebarOpen: true } as never);
		show({ showCollapseToggle: true });
		fireEvent.click(screen.getByRole('button', { name: 'Close sidebar' }));
		expect(useUIStore.getState().sidebarOpen).toBe(false);
		expect(localStorage.sidebar).toBe('false');
	});
});

describe('SidebarContent user menu', () => {
	beforeEach(() => {
		useSettingsModalStore.setState({ open: false, requestedTab: null } as never);
		localStorage.removeItem('theme');
		document.documentElement.className = '';
	});

	it('opens Archived chats in Settings (#1002)', async () => {
		show();
		press(screen.getByRole('button', { name: /Ada/ }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Archived chats' }));
		expect(useSettingsModalStore.getState()).toMatchObject({ open: true, requestedTab: 'archived_chats' });
	});

	it('opens Settings', async () => {
		show();
		press(screen.getByRole('button', { name: /Ada/ }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
		expect(useSettingsModalStore.getState()).toMatchObject({ open: true, requestedTab: null });
	});

	it('chooses the theme from a submenu with words and icons, no emoji (#1089, WRD-6)', async () => {
		show();
		press(screen.getByRole('button', { name: /Ada/ }));
		const theme = await screen.findByRole('menuitem', { name: 'Theme' });
		fireEvent.keyDown(theme, { key: 'ArrowRight' });
		const choices = await screen.findAllByRole('menuitemradio');
		expect(choices.map((c) => c.textContent)).toEqual(['System', 'Dark', 'Black', 'Light']);
		expect(screen.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
		fireEvent.click(screen.getByRole('menuitemradio', { name: 'Light' }));
		expect(localStorage.theme).toBe('light');
		expect(document.documentElement.classList.contains('light')).toBe(true);
		// Saved with the account too (S2-D4), through the settings merge.
		expect(account.update).toHaveBeenCalledWith({ theme: 'light' });
	});

	it('keeps the theme in this browser and says so when the account save fails', async () => {
		account.update.mockRejectedValue(new Error('offline'));
		show();
		press(screen.getByRole('button', { name: /Ada/ }));
		fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Theme' }), { key: 'ArrowRight' });
		fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Black' }));
		expect(localStorage.theme).toBe('oled-dark');
		await vi.waitFor(() => expect(toastError).toHaveBeenCalled());
		expect(toastError.mock.calls[0][0]).toContain('could not be saved to your account');
	});
});

/** AppShell's aside: the rail when closed, the sidebar when open. */
function Aside() {
	const open = useUIStore((state) => state.sidebarOpen);
	return open ? <SidebarContent showCollapseToggle /> : <SidebarRail />;
}

describe('SidebarRail', () => {
	function rail() {
		return render(
			<TooltipProvider>
				<MemoryRouter>
					<SidebarRail />
				</MemoryRouter>
			</TooltipProvider>
		);
	}

	it('offers the same rows as the open sidebar and the account menu, each named (#930, ACT-4)', () => {
		rail();
		const nav = screen.getByRole('navigation', { name: 'Main' });
		const named = [...nav.querySelectorAll('a, button')].map((el) => el.getAttribute('aria-label'));
		expect(named.slice(0, 4)).toEqual(['Open sidebar', 'New chat', 'Search', 'Workspace']);
		expect(named.slice(-2)).toEqual(['More', 'Ada']);
		expect(screen.getByRole('link', { name: 'New chat' }).getAttribute('href')).toBe('/');
		fireEvent.click(screen.getByRole('button', { name: 'Search' }));
		expect(useUIStore.getState().searchOpen).toBe(true);
	});

	it('opens the sidebar, remembers it, and moves focus to the toggle that replaces it (NAV-4)', async () => {
		useUIStore.setState({ sidebarOpen: false } as never);
		render(
			<TooltipProvider>
				<MemoryRouter>
					<Aside />
				</MemoryRouter>
			</TooltipProvider>
		);
		fireEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
		expect(localStorage.sidebar).toBe('true');
		await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close sidebar' })));
		fireEvent.click(screen.getByRole('button', { name: 'Close sidebar' }));
		expect(localStorage.sidebar).toBe('false');
		await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open sidebar' })));
	});

	it('opens the account menu beside the rail, with the same items', async () => {
		useAuthStore.setState({ user: { id: 'u1', name: 'Ada', role: 'user', email: 'ada@example.com' } } as never);
		rail();
		press(screen.getByRole('button', { name: 'Ada' }));
		expect(await screen.findByRole('menuitem', { name: 'Theme' })).toBeTruthy();
		expect(screen.getByText('ada@example.com')).toBeTruthy();
		expect(screen.getByRole('menu').getAttribute('data-side')).toBe('right');
	});
});
