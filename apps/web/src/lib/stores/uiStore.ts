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

/** The chat sidebar's tabs, in their order (docs/plans/chat-sidebar.md). */
export const CHAT_PANEL_TABS = ['plan', 'agents', 'files', 'context', 'controls'] as const;
export type ChatPanelTab = (typeof CHAT_PANEL_TABS)[number];

/** The chat sidebar's last tab, kept per browser. */
const CHAT_PANEL_TAB_KEY = 'chatSidebar.tab';
const readChatPanelTab = (): ChatPanelTab | null => {
	try {
		const tab = localStorage.getItem(CHAT_PANEL_TAB_KEY);
		return CHAT_PANEL_TABS.find((t) => t === tab) ?? null;
	} catch {
		return null;
	}
};

type UIState = {
	/**
	 * The chat sidebar: open or not, and its tab, the last one shown in this
	 * browser (null before the first; the page then picks Agents while a
	 * sub-agent runs, else Plan).
	 */
	chatPanel: { open: boolean; tab: ChatPanelTab | null };
	/** Opens the chat sidebar on `tab` (or moves it there), and remembers the tab. */
	openChatPanel: (tab: ChatPanelTab) => void;
	closeChatPanel: () => void;
	/** Opens the chat sidebar on `tab`, or closes it when it is already open there (the Controls shortcut). */
	toggleChatPanel: (tab: ChatPanelTab) => void;
	/** The chat search dialog (Ctrl/Cmd+K, or Search in the sidebar). */
	searchOpen: boolean;
	setSearchOpen: (open: boolean) => void;
	sidebarOpen: boolean;
	setSidebarOpen: (open: boolean) => void;
	toggleSidebar: () => void;
};

export const useUIStore = create<UIState>((set, get) => ({
	chatPanel: { open: false, tab: readChatPanelTab() },
	openChatPanel: (tab) => {
		try {
			localStorage.setItem(CHAT_PANEL_TAB_KEY, tab);
		} catch {
			// Not kept: it still opens there.
		}
		set({ chatPanel: { open: true, tab } });
	},
	closeChatPanel: () => set((s) => ({ chatPanel: { ...s.chatPanel, open: false } })),
	toggleChatPanel: (tab) => {
		const { open, tab: shown } = get().chatPanel;
		if (open && shown === tab) get().closeChatPanel();
		else get().openChatPanel(tab);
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
