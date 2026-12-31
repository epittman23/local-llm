import {
	Archive,
	ChevronDown,
	LogOut,
	MoreHorizontal,
	PanelLeft,
	Settings,
	Settings2,
	SquarePen,
	SunMoon
} from 'lucide-react';
import { useState } from 'react';
import { NavLink, useLocation } from 'react-router';
import { Tip } from '@/components/common/Tip';
import { implementedTabIds } from '@/components/settings/adminTabComponents';
import { availableTabs } from '@/components/settings/settingsTabs';
import { AppMark } from '@/components/ui/app-mark';
import { ProfileAvatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { ImageButton } from '@/components/ui/image-button';
import { RowButton } from '@/components/ui/row-button';
import { Separator } from '@/components/ui/separator';
import { signOut } from '@/lib/auth/session';
import { useThemeChoice } from '@/lib/settings/useThemeChoice';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore, useWebUIName } from '@/lib/stores/configStore';
import { useSettingsModalStore } from '@/lib/stores/settingsModalStore';
import { useUIStore } from '@/lib/stores/uiStore';
import { isThemeId, THEMES } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { SidebarChannels } from '@/routes/channels/SidebarChannels';
import { ChatList } from '@/routes/chat/sidebar/ChatList';
import { SidebarPinnedNotes } from '@/routes/notes/SidebarPinnedNotes';
import { routePaths } from '@/routes/routePaths';
import { CustomizeSidebarDialog } from './CustomizeSidebarDialog';
import { useSidebarRows } from './sidebarRows';

/**
 * Opens or closes the desktop sidebar from its own toggle, then moves focus
 * to the toggle that replaces it (Close sidebar in the header, Open sidebar
 * on the rail), since the one pressed is unmounted (NAV-4).
 */
function toggleSidebarFrom(open: boolean) {
	useUIStore.getState().setSidebarOpen(open);
	requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-sidebar-toggle]')?.focus());
}

/**
 * The account menu: Settings, Archived chats, Theme (saved with the account,
 * #1089) and Sign out. In the sidebar its trigger is the user's row; on the
 * closed sidebar's rail (`compact`) it is the avatar alone, named and
 * tooltipped with the user's name (ACT-4).
 */
export function UserMenu({ compact = false }: { compact?: boolean }) {
	const user = useAuthStore((state) => state.user);
	const config = useConfigStore((state) => state.config);
	const openSettings = useSettingsModalStore((state) => state.openSettings);
	const tabs = availableTabs(user, config, implementedTabIds);
	const hasSettings = tabs.length > 0;
	const hasArchived = tabs.some((t) => t.id === 'archived_chats');
	const [theme, chooseTheme] = useThemeChoice();
	const name = user?.name ?? 'Signed out';

	const trigger = compact ? (
		<ImageButton shape="circle" aria-label={name} className="size-8 border-0">
			<ProfileAvatar src={user?.profile_image_url} name={user?.name} />
		</ImageButton>
	) : (
		<RowButton className="flex items-center justify-start gap-2 px-2 py-1.5">
			<ProfileAvatar src={user?.profile_image_url} name={user?.name} size="sm" />
			<span className="min-w-0 flex-1 truncate text-sm">{name}</span>
			<ChevronDown aria-hidden className="text-foreground-muted size-4 shrink-0" />
		</RowButton>
	);

	return (
		<DropdownMenu>
			{compact ? (
				<Tip content={name} side="right">
					<DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
				</Tip>
			) : (
				<DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
			)}
			<DropdownMenuContent
				align={compact ? 'end' : 'start'}
				side={compact ? 'right' : undefined}
				sideOffset={compact ? 8 : undefined}
				className="w-56"
			>
				<DropdownMenuLabel className="truncate">{user?.email}</DropdownMenuLabel>
				<DropdownMenuSeparator />
				{hasSettings && (
					<DropdownMenuItem onSelect={() => openSettings()}>
						<Settings className="h-4 w-4" />
						Settings
					</DropdownMenuItem>
				)}
				{hasArchived && (
					<DropdownMenuItem onSelect={() => openSettings('archived_chats')}>
						<Archive className="h-4 w-4" />
						Archived chats
					</DropdownMenuItem>
				)}
				<DropdownMenuSub>
					<DropdownMenuSubTrigger>
						<SunMoon className="size-4" />
						Theme
					</DropdownMenuSubTrigger>
					<DropdownMenuSubContent>
						<DropdownMenuRadioGroup value={theme} onValueChange={(id) => isThemeId(id) && chooseTheme(id)}>
							{THEMES.map(({ id, label, icon: Icon }) => (
								<DropdownMenuRadioItem key={id} value={id}>
									<Icon className="size-4" />
									{label}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={() => void signOut()}>
					<LogOut className="h-4 w-4" />
					Sign out
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** A row at the top of the sidebar: an icon and its name; the open page's row is filled. */
const ROW =
	'text-body text-foreground-strong hover:bg-surface-3 aria-[current=page]:bg-surface-3 flex h-8 w-full min-w-0 shrink-0 items-center gap-2.5 rounded-lg px-2 transition-colors pointer-coarse:h-11';

/** The rows this person hid, and the dialog that changes them. Its trigger is filled while one of them is the open page. */
function MoreMenu({ rail = false, onNavigate }: { rail?: boolean; onNavigate?: () => void }) {
	const { rows, choices, save } = useSidebarRows();
	const [customizing, setCustomizing] = useState(false);
	const setSearchOpen = useUIStore((state) => state.setSearchOpen);
	const { pathname } = useLocation();
	const hidden = rows.filter((r) => !r.shown);
	const here = hidden.some((r) => r.to && (pathname === r.to || pathname.startsWith(`${r.to}/`)));
	const trigger = rail ? (
		<Button variant="ghost" size="icon" aria-label="More" className={cn(here && 'bg-surface-3')}>
			<MoreHorizontal aria-hidden className="size-4" />
		</Button>
	) : (
		<RowButton className={cn(ROW, here && 'bg-surface-3')}>
			<MoreHorizontal aria-hidden className="size-4 shrink-0" />
			More
		</RowButton>
	);
	return (
		<>
			<DropdownMenu>
				{rail ? (
					<Tip content="More" side="right">
						<DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
					</Tip>
				) : (
					<DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
				)}
				<DropdownMenuContent side={onNavigate ? 'bottom' : 'right'} align="start" className="w-52">
					{hidden.map(({ id, to, icon: Icon, label }) =>
						to ? (
							<DropdownMenuItem key={id} asChild>
								<NavLink to={to} onClick={onNavigate}>
									<Icon /> {label}
								</NavLink>
							</DropdownMenuItem>
						) : (
							<DropdownMenuItem key={id} onSelect={() => setSearchOpen(true)}>
								<Icon /> {label}
							</DropdownMenuItem>
						)
					)}
					{hidden.length > 0 && <DropdownMenuSeparator />}
					<DropdownMenuItem onSelect={() => setCustomizing(true)}>
						<Settings2 /> Customize sidebar
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<CustomizeSidebarDialog
				open={customizing}
				onOpenChange={setCustomizing}
				rows={rows}
				choices={choices}
				onSave={save}
			/>
		</>
	);
}

/**
 * The closed desktop sidebar (#930): a 48 px rail with Open sidebar, New chat,
 * the same rows as the open one and More, and the account menu at the foot,
 * each an icon named by its tooltip (ACT-4, OVL-4), so closing the sidebar
 * loses none of them. Phones have the drawer instead.
 */
export function SidebarRail() {
	const setSearchOpen = useUIStore((state) => state.setSearchOpen);
	const { rows } = useSidebarRows();
	const item = 'aria-[current=page]:bg-surface-3 shrink-0';
	return (
		<nav aria-label="Main" className="flex h-full flex-col items-center gap-1 py-3">
			<Tip content="Open sidebar" side="right">
				<Button
					variant="ghost"
					size="icon"
					aria-label="Open sidebar"
					data-sidebar-toggle
					onClick={() => toggleSidebarFrom(true)}
				>
					<PanelLeft aria-hidden className="size-4" />
				</Button>
			</Tip>
			<div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto">
				<Tip content="New chat" side="right">
					<Button asChild variant="ghost" size="icon" aria-label="New chat" className={item}>
						<NavLink to={routePaths.home} end>
							<SquarePen aria-hidden className="size-4" />
						</NavLink>
					</Button>
				</Tip>
				{rows
					.filter((r) => r.shown)
					.map(({ id, to, icon: Icon, label }) => (
						<Tip key={id} content={label} side="right">
							{to ? (
								<Button asChild variant="ghost" size="icon" aria-label={label} className={item}>
									<NavLink to={to}>
										<Icon aria-hidden className="size-4" />
									</NavLink>
								</Button>
							) : (
								<Button
									variant="ghost"
									size="icon"
									aria-label={label}
									className={item}
									onClick={() => setSearchOpen(true)}
								>
									<Icon aria-hidden className="size-4" />
								</Button>
							)}
						</Tip>
					))}
				<MoreMenu rail />
			</div>
			<UserMenu compact />
		</nav>
	);
}

/**
 * The nav content shared by the desktop persistent aside and the mobile
 * Sheet (see AppShell.tsx) -- one component, two containers, so the two
 * can't silently drift apart the way a hand-duplicated copy would.
 *
 * Exactly as tall as its container (LAY-7): the header, the rows and the user
 * row stay put, and only the lists between them scroll, never sideways (#903,
 * #904). On touch, whose rows are 44 px, and on a short screen the rows
 * scroll with the lists, so many rows cannot squeeze the chats out.
 */
export function SidebarContent({
	onNavigate,
	showCollapseToggle = false
}: {
	onNavigate?: () => void;
	showCollapseToggle?: boolean;
}) {
	const setSearchOpen = useUIStore((state) => state.setSearchOpen);
	const appName = useWebUIName();
	const { rows } = useSidebarRows();

	return (
		<nav aria-label="Main" className="flex h-full min-h-0 w-full flex-col">
			<div className="flex items-center gap-2 px-4 py-3">
				<AppMark size={24} />
				<span className="text-body font-title min-w-0 flex-1 truncate">{appName}</span>
				{showCollapseToggle && (
					<Tip content="Close sidebar" side="right">
						<Button
							variant="ghost"
							size="icon"
							aria-label="Close sidebar"
							data-sidebar-toggle
							onClick={() => toggleSidebarFrom(false)}
						>
							<PanelLeft aria-hidden className="h-4 w-4" />
						</Button>
					</Tip>
				)}
			</div>

			<div className="flex min-h-0 flex-1 flex-col pointer-coarse:overflow-x-hidden pointer-coarse:overflow-y-auto [@media(max-height:600px)]:overflow-x-hidden [@media(max-height:600px)]:overflow-y-auto">
				<ul aria-label="Pages" className="flex shrink-0 flex-col gap-0.5 px-2">
					<li>
						<NavLink to={routePaths.home} end onClick={onNavigate} className={ROW}>
							<SquarePen aria-hidden className="size-4 shrink-0" />
							New chat
						</NavLink>
					</li>
					{rows
						.filter((r) => r.shown)
						.map(({ id, to, icon: Icon, label }) => (
							<li key={id}>
								{to ? (
									<NavLink to={to} onClick={onNavigate} className={ROW}>
										<Icon aria-hidden className="size-4 shrink-0" />
										<span className="truncate">{label}</span>
									</NavLink>
								) : (
									<RowButton onClick={() => setSearchOpen(true)} className={ROW}>
										<Icon aria-hidden className="size-4 shrink-0" />
										{label}
									</RowButton>
								)}
							</li>
						))}
					<li>
						<MoreMenu onNavigate={onNavigate} />
					</li>
				</ul>

				<div
					data-slot="sidebar-list"
					className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-2 pointer-coarse:flex-none pointer-coarse:overflow-visible [@media(max-height:600px)]:flex-none [@media(max-height:600px)]:overflow-visible"
				>
					<SidebarChannels onNavigate={onNavigate} />
					<SidebarPinnedNotes onNavigate={onNavigate} />
					<ChatList onNavigate={onNavigate} />
				</div>
			</div>

			<Separator />

			<div className="p-2">
				<UserMenu />
			</div>
		</nav>
	);
}
