import { create } from 'zustand';

// Mirrors d863707:apps/openwebui/src/lib/stores/index.ts's `showSidebar` writable +
// its localStorage.sidebar persistence (see layout/Sidebar.svelte's own
// onMount/subscribe pair): a boolean in one localStorage key. Unlike Open
// WebUI it starts open (#930): only a person who has closed it finds it
// closed. Below md the aside is hidden and the drawer has its own state, so
// this decides nothing on a phone.
const readPersistedSidebarOpen = () => {
	try {
		return localStorage.sidebar !== 'false';
	} catch {
		return true;
	}
};

/** Where Activity can be opened: at a section of its summary, or on Controls, its other view. */
export type ChatPanelPlace = 'files' | 'context' | 'controls';

type UIState = {
	/**
	 * Activity (docs/plans/app-layout.md): open or not, and where: null is
	 * the summary from its top. `asked` counts the asks, so asking again for
	 * the place it is at moves there again.
	 */
	chatPanel: { open: boolean; at: ChatPanelPlace | null; asked: number };
	/** Opens Activity at `at` (or moves it there), or at the top of its summary. */
	openChatPanel: (at?: ChatPanelPlace) => void;
	closeChatPanel: () => void;
	/** Opens Activity on Controls, or closes it when it is already there (the Controls shortcut). */
	toggleChatControls: () => void;
	/** The chat search dialog (Ctrl/Cmd+K, or Search in the sidebar). */
	searchOpen: boolean;
	setSearchOpen: (open: boolean) => void;
	sidebarOpen: boolean;
	setSidebarOpen: (open: boolean) => void;
	toggleSidebar: () => void;
};

export const useUIStore = create<UIState>((set, get) => ({
	chatPanel: { open: false, at: null, asked: 0 },
	openChatPanel: (at) => set((s) => ({ chatPanel: { open: true, at: at ?? null, asked: s.chatPanel.asked + 1 } })),
	closeChatPanel: () => set((s) => ({ chatPanel: { ...s.chatPanel, open: false } })),
	toggleChatControls: () => {
		const { open, at } = get().chatPanel;
		if (open && at === 'controls') get().closeChatPanel();
		else get().openChatPanel('controls');
	},
	searchOpen: false,
	setSearchOpen: (searchOpen) => set({ searchOpen }),
	sidebarOpen: readPersistedSidebarOpen(),
	setSidebarOpen: (open) => {
		if (typeof localStorage !== 'undefined') localStorage.sidebar = String(open);
		set({ sidebarOpen: open });
	},
	toggleSidebar: () => get().setSidebarOpen(!get().sidebarOpen)
}));
