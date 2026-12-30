import { Menu, SquarePen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet } from 'react-router';
import { SettingsModal } from '@/components/settings/SettingsModal';
import { AppMark } from '@/components/ui/app-mark';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAuthGate } from '@/lib/auth/useAuthGate';
import { usePush } from '@/lib/push/usePush';
import { useUserSettings } from '@/lib/settings/userSettings';
import { useSettingsUrl } from '@/lib/settings/useSettingsUrl';
import { useSocketReady } from '@/lib/socket/SocketProvider';
import { useWebUIName } from '@/lib/stores/configStore';
import { useUIStore } from '@/lib/stores/uiStore';
import { applyTheme, getTheme, isThemeId } from '@/lib/theme';
import { useRouteTitle } from '@/lib/ui/pageTitle';
import { useShortcuts } from '@/lib/useShortcuts';
import { cn } from '@/lib/utils';
import { setAppFontFamily, setTextScale } from '@/lib/utils/textScale';
import { useCalendarAlerts } from '@/routes/calendar/useCalendarAlerts';
import { useChannelUnreadEvents } from '@/routes/channels/useChannels';
import { PendingWorkspacesDialog } from '@/routes/chat/PendingWorkspacesDialog';
import { SearchChatsDialog } from '@/routes/chat/sidebar/ChatDialogs';
import { routePaths } from '@/routes/routePaths';
import { BootSplash } from './BootSplash';
import { useKeyboardInset } from './keyboardInset';
import { ShellBarHeadingContext, ShellBarSlotContext } from './ShellBarSlot';
import { SidebarContent, SidebarRail } from './Sidebar';
import { useTopBand } from './topBand';

/** The id of the region the skip link moves to. */
const CONTENT_ID = 'content';

/**
 * Below md and under 520 px of height, how far a page's first row starts from
 * the left, clear of the floating menu button (ModelSelector, the section
 * layouts' page header). 0 everywhere else.
 */
const SHORT_PHONE_INSET = 'max-md:[@media(max-height:520px)]:[--shell-menu-inset:2.25rem]';
/** The phone bar folding away on a short screen, leaving its menu button floating at the top left. */
const SHORT_PHONE_BAR = 'max-md:[@media(max-height:520px)]:contents';
const SHORT_PHONE_MENU =
	'max-md:[@media(max-height:520px)]:bg-surface-2 max-md:[@media(max-height:520px)]:border-border-divider max-md:[@media(max-height:520px)]:fixed max-md:[@media(max-height:520px)]:top-[calc(var(--safe-top)+0.5rem)] max-md:[@media(max-height:520px)]:left-[calc(var(--safe-left)+0.5rem)] max-md:[@media(max-height:520px)]:z-40 max-md:[@media(max-height:520px)]:border';
/** What else the bar holds (the mark, the page's name, New chat) leaves with it. */
const SHORT_PHONE_HIDDEN = '[@media(max-height:520px)]:hidden';
/** A page's own heading (the chat's title and model) floats between the menu button and the slot. */
const SHORT_PHONE_HEADING =
	'max-md:[@media(max-height:520px)]:fixed max-md:[@media(max-height:520px)]:top-[calc(var(--safe-top)+0.5rem)] max-md:[@media(max-height:520px)]:left-[calc(var(--safe-left)+3.75rem)] max-md:[@media(max-height:520px)]:z-40 max-md:[@media(max-height:520px)]:max-w-[calc(100vw-14.5rem)] max-md:[@media(max-height:520px)]:rounded-lg max-md:[@media(max-height:520px)]:border max-md:[@media(max-height:520px)]:border-border-divider max-md:[@media(max-height:520px)]:bg-surface-2';
/** A page's own bar buttons (the slot) float at the top right instead, like the menu button at the left. */
const SHORT_PHONE_SLOT =
	'max-md:[@media(max-height:520px)]:bg-surface-2 max-md:[@media(max-height:520px)]:border-border-divider max-md:[@media(max-height:520px)]:fixed max-md:[@media(max-height:520px)]:top-[calc(var(--safe-top)+0.5rem)] max-md:[@media(max-height:520px)]:right-[calc(var(--safe-right)+0.5rem)] max-md:[@media(max-height:520px)]:z-40 max-md:[@media(max-height:520px)]:rounded-lg max-md:[@media(max-height:520px)]:border';

/**
 * The persistent shell every React route renders inside (see AppRouter.tsx):
 * a collapsible desktop sidebar, a Sheet-based mobile drawer sharing the same
 * nav content, and the route's own element in <Outlet />. Reach-for-this-first
 * per the shadcn skill's own mobile-nav recipe (Sheet + Button + Separator).
 *
 * Also the route gate: every route in AppRouter.tsx is a child of AppShell,
 * so gating here (rather than per-route) covers all of them at once, the
 * same way d863707:apps/openwebui/src/routes/(app)/+layout.svelte gates every page
 * under its route group in one place.
 */
export function AppShell() {
	const authStatus = useAuthGate();
	useSettingsUrl();
	useKeyboardInset();
	usePush();
	useChannelUnreadEvents();
	useCalendarAlerts();
	// The socket connects once the shell and its route have attached their
	// listeners, so nothing sent right after a sign-in is lost (#674).
	useSocketReady(authStatus === 'authenticated');
	const sidebarOpen = useUIStore((state) => state.sidebarOpen);
	const [mobileOpen, setMobileOpen] = useState(false);
	const searchOpen = useUIStore((state) => state.searchOpen);
	const appName = useWebUIName();
	const { page, heading, foldsBar } = useRouteTitle();
	const closeDrawer = () => setMobileOpen(false);
	const setSearchOpen = useUIStore((state) => state.setSearchOpen);
	// A state, not a ref: the bar mounts only once the shell replaces the splash.
	const [bar, setBar] = useState<HTMLElement | null>(null);
	useTopBand(bar);
	// Where a page puts its own buttons in the phone bar (ShellBarPortal).
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	// Where a page names itself in the bar instead of the route's name (ShellBarHeading).
	const [headingElement, setHeadingElement] = useState<HTMLElement | null>(null);
	const [ownHeading, setOwnHeading] = useState(false);
	const barHeading = useMemo(() => ({ element: headingElement, claim: setOwnHeading }), [headingElement]);

	// The user's keyboard shortcuts (Ctrl/Cmd+K search, Ctrl/Cmd+Shift+O new chat, ...).
	useShortcuts();

	// The saved UI scale and font apply on every load, as +layout.svelte does,
	// not only while they are changed in Settings (docs/history/code-review.md M7).
	const { settings } = useUserSettings();
	const textScale = (settings as Record<string, unknown> | null)?.textScale;
	const fontFamily = (settings as Record<string, unknown> | null)?.fontFamily;
	useEffect(() => {
		setTextScale(typeof textScale === 'number' ? textScale : 1);
		setAppFontFamily(typeof fontFamily === 'string' ? fontFamily : null);
	}, [textScale, fontFamily]);

	// The theme saved with the account (#1089) wins over this browser's cached
	// one, once per load: another device may have changed it since. Only once,
	// so a failed save's rollback never undoes a choice made on this page.
	const accountThemeApplied = useRef(false);
	useEffect(() => {
		if (!settings || accountThemeApplied.current) return;
		accountThemeApplied.current = true;
		const saved = (settings as Record<string, unknown>).theme;
		if (isThemeId(saved) && saved !== getTheme()) applyTheme(saved);
	}, [settings]);

	// 'pending': the session bootstrap (lib/auth/session.ts) hasn't resolved
	// yet -- show the boot splash rather than flash the shell before we know if
	// there's a user. 'anonymous': useAuthGate's effect is already navigating
	// away to /auth; still show only the splash so nothing protected flashes
	// during that redirect's own round trip.
	if (authStatus !== 'authenticated') return <BootSplash />;

	return (
		<div className="safe-screen flex h-svh w-full overflow-hidden">
			{/* A11Y-3: the first stop for Tab, so the keyboard can pass the navigation. */}
			<a
				href={`#${CONTENT_ID}`}
				onClick={(e) => {
					e.preventDefault();
					document.getElementById(CONTENT_ID)?.focus();
				}}
				className="bg-brand text-brand-foreground sr-only rounded-lg px-3 py-2 focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50"
			>
				Skip to content
			</a>
			<aside
				aria-label="Sidebar"
				className={cn('hidden h-full shrink-0 border-r md:block', sidebarOpen ? 'w-64' : 'w-12')}
			>
				{/* Closed, the sidebar is a 48 px rail (#930), and its content is
				    unmounted, not just clipped: a flex child's default min-width
				    is its content's intrinsic size, so a clipped nav link could
				    stay a real click target -- found by a Playwright smoke test
				    clicking a "hidden" sidebar link. */}
				{sidebarOpen ? <SidebarContent showCollapseToggle /> : <SidebarRail />}
			</aside>

			<div className={cn('flex min-w-0 flex-1 flex-col', foldsBar && SHORT_PHONE_INSET)}>
				{/* A11Y-5: on a short phone screen (200% zoom, landscape) the bar folds
				    away and only its menu button stays, floating at the top left, on
				    routes whose handle says foldsBar: their first row leaves room for
				    it (--shell-menu-inset). Other pages keep the bar. */}
				<header
					ref={setBar}
					className={cn(
						'flex items-center gap-2 p-2 md:hidden',
						!ownHeading && 'border-b',
						foldsBar && SHORT_PHONE_BAR
					)}
				>
					<Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
						<SheetTrigger asChild>
							<Button
								variant={ownHeading ? 'outline' : 'ghost'}
								size="icon"
								aria-label="Open navigation menu"
								className={cn('rounded-full', foldsBar && SHORT_PHONE_MENU)}
							>
								<Menu aria-hidden className="h-5 w-5" />
							</Button>
						</SheetTrigger>
						{/*
						 * 320 px, or 85% of a narrower screen, so that on touch every destination's
						 * name fits beside its icon in two columns (TYP-7, OVL-4); the variant's own
						 * width is `data-[side=left]:w-3/4`.
						 */}
						<SheetContent side="left" className="gap-0 p-0 data-[side=left]:w-[min(20rem,85vw)]">
							<SheetTitle className="sr-only">Navigation</SheetTitle>
							<SidebarContent onNavigate={closeDrawer} />
						</SheetContent>
					</Sheet>
					{/* The page's name, so the bar says where you are; the app's name is the mark's (WRD-3). */}
					<div
						ref={setHeadingElement}
						className={cn('flex min-w-0 flex-1 items-center empty:hidden', foldsBar && SHORT_PHONE_HEADING)}
					/>
					{!ownHeading && (
						<>
							<AppMark size={24} label={appName} className={cn(foldsBar && SHORT_PHONE_HIDDEN)} />
							<span
								className={cn('text-body font-title min-w-0 flex-1 truncate', foldsBar && SHORT_PHONE_HIDDEN)}
								title={page ?? appName}
							>
								{page ?? appName}
							</span>
						</>
					)}
					{/* The page's own buttons (the chat's sidebar button and menu, #1091). */}
					<div
						ref={setSlot}
						data-testid="shell-bar-slot"
						className={cn(
							'flex shrink-0 items-center gap-2 empty:hidden',
							foldsBar && SHORT_PHONE_SLOT,
							foldsBar && ownHeading && 'max-md:[@media(max-height:520px)]:rounded-full'
						)}
					/>
					{!ownHeading && (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									asChild
									variant="ghost"
									size="icon"
									aria-label="New chat"
									className={cn(foldsBar && SHORT_PHONE_HIDDEN)}
								>
									<Link to={routePaths.home}>
										<SquarePen aria-hidden className="h-5 w-5" />
									</Link>
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">New chat</TooltipContent>
						</Tooltip>
					)}
				</header>

				<main id={CONTENT_ID} tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
					{heading === 'sr' && <h1 className="sr-only">{page}</h1>}
					<ShellBarHeadingContext.Provider value={barHeading}>
						<ShellBarSlotContext.Provider value={slot}>
							<Outlet />
						</ShellBarSlotContext.Provider>
					</ShellBarHeadingContext.Provider>
				</main>
				<SettingsModal />
				<SearchChatsDialog open={searchOpen} onOpenChange={setSearchOpen} />
				<PendingWorkspacesDialog />
			</div>
		</div>
	);
}
