import {
	Calendar,
	ChartBar,
	Clock,
	FlaskConical,
	House,
	LayoutGrid,
	type LucideIcon,
	NotebookText,
	Search,
	Server,
	ShieldCheck
} from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { toastFailure } from '@/components/common/failureToast';
import { canUseFeature } from '@/lib/access/features';
import { useUserSettings } from '@/lib/settings/userSettings';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { routePaths } from '@/routes/routePaths';

/** A row of the sidebar under New chat; without `to` it is Search, which opens a dialog. */
export type SidebarRow = { id: string; label: string; icon: LucideIcon; to?: string };
/** Where a person put a row: in the sidebar, or in More. Saved as `ui.sidebarRows`, in order. */
export type SidebarChoice = { id: string; shown: boolean };

export const SIDEBAR_ROWS: SidebarRow[] = [
	{ id: 'search', label: 'Search', icon: Search },
	{ id: 'workspace', label: 'Workspace', icon: LayoutGrid, to: routePaths.workspace },
	{ id: 'notes', label: 'Notes', icon: NotebookText, to: routePaths.notes },
	{ id: 'automations', label: 'Automations', icon: Clock, to: routePaths.automations },
	{ id: 'benchmarks', label: 'Benchmarks', icon: ChartBar, to: routePaths.benchmarks },
	{ id: 'server', label: 'Server', icon: Server, to: routePaths.server },
	{ id: 'home', label: 'Home', icon: House, to: routePaths.homePage },
	{ id: 'calendar', label: 'Calendar', icon: Calendar, to: routePaths.calendar },
	{ id: 'playground', label: 'Playground', icon: FlaskConical, to: routePaths.playground },
	{ id: 'admin', label: 'Admin', icon: ShieldCheck, to: routePaths.admin }
];

/** Saves a change to the choices as they are now, or goes back to the default for null. */
export type SaveChoices = (change: ((current: SidebarChoice[]) => SidebarChoice[]) | null) => void;

const SHOWN = new Set(['search', 'workspace', 'notes', 'automations', 'benchmarks', 'server']);
export const DEFAULT_CHOICES: SidebarChoice[] = SIDEBAR_ROWS.map(({ id }) => ({ id, shown: SHOWN.has(id) }));

/**
 * The saved choices made whole: a row added to the app since they were saved
 * goes to More, and an id this version does not know is kept, so saving from
 * here never drops it. Anything that is not a list of choices is the default.
 */
export function parseChoices(saved: unknown): SidebarChoice[] {
	const choices = new Map<string, SidebarChoice>();
	for (const c of Array.isArray(saved) ? saved : [])
		if (typeof c?.id === 'string' && !choices.has(c.id)) choices.set(c.id, { id: c.id, shown: c.shown === true });
	if (choices.size === 0) return DEFAULT_CHOICES;
	for (const { id } of SIDEBAR_ROWS) if (!choices.has(id)) choices.set(id, { id, shown: false });
	return [...choices.values()];
}

/** `id` moved to where `target` is; the rows between them shift by one. */
export function moveChoice(choices: SidebarChoice[], id: string, target: string): SidebarChoice[] {
	const from = choices.findIndex((c) => c.id === id);
	const to = choices.findIndex((c) => c.id === target);
	if (from < 0 || to < 0 || from === to) return choices;
	const next = [...choices];
	next.splice(to, 0, ...next.splice(from, 1));
	return next;
}

/** `id` moved past its neighbour among `visible` (the rows the account may use), as they are ordered in `choices`. */
export function stepChoice(choices: SidebarChoice[], id: string, by: 'up' | 'down', visible: string[]) {
	const order = choices.filter((c) => visible.includes(c.id)).map((c) => c.id);
	const target = order[order.indexOf(id) + (by === 'up' ? -1 : 1)];
	return target ? moveChoice(choices, id, target) : choices;
}

const CACHE = 'sidebarRows';

/** The last choices this browser saw for this account, so the rows do not jump while the settings load. */
function readCached(user: string | undefined): unknown {
	try {
		const cached = JSON.parse(localStorage.getItem(CACHE) ?? 'null');
		return cached?.user === user ? cached?.rows : undefined;
	} catch {
		return undefined;
	}
}

function writeCached(user: string | undefined, rows: unknown) {
	try {
		localStorage.setItem(CACHE, JSON.stringify({ user, rows }));
	} catch {
		// Storage is off: the rows start from the default until the settings load.
	}
}

export type SidebarRowState = SidebarRow & { shown: boolean };

/**
 * The rows this account may use, in its own order, and how to change them.
 * `choices` is the whole saved list, with the rows this account may not use
 * now; `save(null)` goes back to the default.
 */
export function useSidebarRows() {
	const user = useAuthStore((s) => s.user);
	const config = useConfigStore((s) => s.config);
	const { settings, update } = useUserSettings();
	const saved = settings ? settings.sidebarRows : undefined;
	useEffect(() => {
		if (settings) writeCached(user?.id, saved);
	}, [settings, saved, user?.id]);

	const choices = useMemo(() => parseChoices(settings ? saved : readCached(user?.id)), [settings, saved, user?.id]);

	const isAdmin = user?.role === 'admin';
	const allowed = (id: string) => {
		if (id === 'admin') return isAdmin;
		if (id === 'benchmarks' || id === 'server') return isAdmin && config?.features?.enable_benchmarks !== false;
		if (id === 'notes' || id === 'automations' || id === 'calendar' || id === 'playground')
			return canUseFeature(id, user, config);
		return true;
	};
	const rows = choices.flatMap(({ id, shown }): SidebarRowState[] => {
		const row = SIDEBAR_ROWS.find((r) => r.id === id);
		return row && allowed(id) ? [{ ...row, shown }] : [];
	});

	const save: SaveChoices = (change) =>
		void Promise.resolve(update((current) => ({ sidebarRows: change?.(parseChoices(current.sidebarRows)) }))).catch(
			(e) => toastFailure("Couldn't save the sidebar", e)
		);

	return { rows, choices, save };
}
