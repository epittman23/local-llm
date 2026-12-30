import { PanelRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { ReactNode } from 'react';
import { ContextBreakdown } from '@/components/chat/ContextMeter';
import { PlanSteps } from '@/components/chat/PlanList';
import { ListEmptyState } from '@/components/common/ListChrome';
import { Tip } from '@/components/common/Tip';
import { SidePanel } from '@/components/layout/SidePanel';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { ContextReading } from '@/lib/chat/contextMeter';
import { agentsButtonText } from '@/lib/chat/subagents';
import { type PlanStep, planAtRest } from '@/lib/chat/tasks';
import type { WorkspaceEntry } from '@/lib/chat/workspaceTree';
import { useAuthStore } from '@/lib/stores/authStore';
import { CHAT_PANEL_TABS, type ChatPanelTab } from '@/lib/stores/uiStore';
import { AgentsList } from './AgentsList';
import { FilesList } from './FilesList';
import type { useSubagents } from './useSubagents';
import type { useWorkspaceFiles } from './useWorkspaceFiles';
import { downloadWorkspace } from './workspaceDownload';

const TAB_NAMES: Record<ChatPanelTab, string> = {
	plan: 'Plan',
	agents: 'Agents',
	files: 'Files',
	context: 'Context',
	controls: 'Controls'
};

/**
 * The chat sidebar's one button, in the chat header on every chat: a badge
 * counts the running sub-agents, and then its name says so ("2 agents
 * running"), else "Activity". Its dot says the chat's parameters differ
 * from the defaults (#996), in words for a screen reader.
 */
export function ChatSidebarButton({
	running,
	changed,
	open,
	phone,
	onClick
}: {
	running: number;
	/** How many of the chat's parameters differ from the defaults. */
	changed: number;
	open: boolean;
	/** The phone's app bar: 44 px buttons (LAY-3). */
	phone: boolean;
	onClick: () => void;
}) {
	const name = running > 0 ? agentsButtonText(running) : 'Activity';
	return (
		<Tip content={changed ? `${name}. Controls: ${changed} changed` : name}>
			<Button
				type="button"
				aria-label={name}
				aria-description={changed ? `Controls: ${changed} changed` : undefined}
				aria-pressed={open}
				onClick={onClick}
				variant={open ? 'secondary' : phone ? 'outline' : 'ghost'}
				size={running > 0 ? (phone ? 'default' : 'sm') : phone ? 'icon' : 'icon-sm'}
				className={cn('relative tabular-nums max-md:min-w-11', phone && 'rounded-full')}
				data-testid="chat-sidebar-button"
			>
				<PanelRight aria-hidden className="size-4" />
				{running > 0 && (
					<span aria-hidden data-testid="chat-sidebar-badge">
						{running}
					</span>
				)}
				{changed > 0 && (
					<span
						aria-hidden
						data-testid="controls-changed"
						className="bg-brand absolute top-0.5 left-0.5 size-1.5 rounded-full"
					/>
				)}
			</Button>
		</Tip>
	);
}

/** A tab's panel: it scrolls, keeping room inside its edge for the focus outline (A11Y-1). */
const PANE = 'min-h-0 overflow-x-hidden overflow-y-auto px-3 py-2';

/**
 * The chat sidebar (docs/plans/chat-sidebar.md): the side panel's occupant
 * beside the canvas (CNV-2), with a tab for each thing about the chat: its
 * plan, its sub-agents, its workspace's files (a saved chat only), how full
 * its context window is, and Controls. The tab is the page's, so coming back
 * from a file in the canvas finds Files as it was left.
 */
export function ChatSidebar({
	open,
	onClose,
	chatId,
	tab,
	onTab,
	plan,
	generating,
	agents,
	onOpenAgent,
	onStopAgent,
	files,
	workspace,
	focusPath,
	onFocused,
	onOpenFile,
	context,
	controls,
	storageKey = 'sidePanel.chat',
	focusOnOpen
}: {
	open: boolean;
	onClose: () => void;
	chatId: string | null;
	/** The tab to show; Files falls back to Plan on a chat that is not saved, which has no Files tab. */
	tab: ChatPanelTab;
	onTab: (tab: ChatPanelTab) => void;
	plan: PlanStep[];
	/** A reply is being written: a step in progress is worked on; otherwise it reads as to do (`planAtRest`). */
	generating: boolean;
	agents: ReturnType<typeof useSubagents>;
	/** Opens a sub-agent's chat. */
	onOpenAgent: (id: string) => void;
	/** Settles when the stop has been asked for; a failure is reported by the caller. */
	onStopAgent: (id: string) => Promise<void>;
	files: ReturnType<typeof useWorkspaceFiles>;
	/** Code can run here, so the chat can have a workspace; without it Files says the chat has none. */
	workspace: boolean;
	/** The row to focus when Files shows, once: the file that was open in the canvas. */
	focusPath: string | null;
	onFocused: () => void;
	onOpenFile: (entry: WorkspaceEntry) => void;
	/** The latest reading of the chat's context window, for the Context tab. */
	context: ContextReading | null;
	/** The Controls tab's content (the chat's parameters). */
	controls: ReactNode;
	/** Where its width is kept: a demo keeps its own, apart from the chat's. */
	storageKey?: string;
	/** Focus its heading on opening (the default); a demo that opens by itself does not take the focus. */
	focusOnOpen?: boolean;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const shownPlan = generating ? plan : planAtRest(plan);
	const tabs = CHAT_PANEL_TABS.filter((t) => t !== 'files' || files.saved);
	const shown = tabs.includes(tab) ? tab : 'plan';
	return (
		<SidePanel
			open={open}
			onClose={onClose}
			title="Activity"
			storageKey={storageKey}
			focusOnOpen={focusOnOpen}
			defaultWidth={384}
			minWidth={320}
		>
			<Tabs
				value={shown}
				onValueChange={(value) => onTab(tabs.find((t) => t === value) ?? 'plan')}
				className="min-h-0 flex-1 gap-0"
			>
				{/* Five tabs may not fit a narrow panel: the row scrolls sideways, never the page (LAY-4). Its bottom
				    padding keeps the active tab's underline inside the scroller. */}
				<div className="shrink-0 overflow-x-auto px-4 pb-1.5" data-testid="chat-sidebar-tabs">
					<TabsList variant="line" className="justify-start pointer-coarse:min-h-11">
						{tabs.map((t) => (
							<TabsTrigger key={t} value={t} className="flex-none pointer-coarse:min-h-11">
								{TAB_NAMES[t]}
							</TabsTrigger>
						))}
					</TabsList>
				</div>
				<TabsContent value="plan" className={PANE}>
					{shownPlan.length ? (
						<PlanSteps plan={shownPlan} />
					) : (
						<ListEmptyState
							title="No plan yet"
							description="For a task of several steps, the model makes a plan and works through it. Its steps show here."
						/>
					)}
				</TabsContent>
				<TabsContent value="agents" className={PANE}>
					<AgentsList
						rows={agents.rows}
						loading={agents.loading}
						failed={agents.failed}
						error={agents.error}
						retrying={agents.retrying}
						onRetry={agents.refetch}
						onOpen={onOpenAgent}
						onStop={onStopAgent}
					/>
				</TabsContent>
				{files.saved && (
					<TabsContent value="files" className={PANE}>
						{workspace ? (
							<FilesList
								folders={files.folders}
								expanded={files.expanded}
								refreshing={files.refreshing}
								focusPath={focusPath}
								onFocused={onFocused}
								onToggle={files.toggle}
								onRetry={files.retry}
								onRefresh={files.refresh}
								onOpen={onOpenFile}
								onDownload={(path, kind) => downloadWorkspace(token, chatId ?? '', path, kind)}
							/>
						) : (
							<ListEmptyState
								title="This chat has no sandbox"
								description="A sandbox is the folder the model keeps its files in when it runs code, and running code is off here."
							/>
						)}
					</TabsContent>
				)}
				<TabsContent value="context" className={PANE}>
					{context ? (
						<ContextBreakdown reading={context} />
					) : (
						<ListEmptyState
							title="Nothing measured yet"
							description="How much of the model's context window a request uses shows here once the model has been asked."
						/>
					)}
				</TabsContent>
				<TabsContent value="controls" className="flex min-h-0 flex-col pt-2">
					{controls}
				</TabsContent>
			</Tabs>
		</SidePanel>
	);
}
