import { ArrowLeft, ChevronRight, FolderOpen, PanelRight, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { ContextBreakdown } from '@/components/chat/ContextMeter';
import { PlanSteps } from '@/components/chat/PlanList';
import { ListEmptyState } from '@/components/common/ListChrome';
import { Tip } from '@/components/common/Tip';
import { SidePanel } from '@/components/layout/SidePanel';
import { Button } from '@/components/ui/button';
import { RowButton } from '@/components/ui/row-button';
import type { ContextReading } from '@/lib/chat/contextMeter';
import { agentsButtonText } from '@/lib/chat/subagents';
import { type PlanStep, planAtRest, planCountText } from '@/lib/chat/tasks';
import type { WorkspaceEntry } from '@/lib/chat/workspaceTree';
import { useAuthStore } from '@/lib/stores/authStore';
import type { ChatPanelPlace } from '@/lib/stores/uiStore';
import { cn } from '@/lib/utils';
import { AgentsList } from './AgentsList';
import { FilesList } from './FilesList';
import type { useSubagents } from './useSubagents';
import type { useWorkspaceFiles } from './useWorkspaceFiles';
import { downloadWorkspace } from './workspaceDownload';

/**
 * Activity's one button, in the chat header on every chat: a badge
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

/** How many rows of a long list the summary shows at first. */
const FIRST_AGENTS = 4;
const FIRST_FILES = 8;

/** One section of the summary, named by its heading, with what is worth knowing at a glance at its end. */
function Section({
	title,
	note,
	headingRef,
	sectionRef,
	children
}: {
	title: string;
	note?: string;
	headingRef?: Ref<HTMLHeadingElement>;
	sectionRef?: Ref<HTMLElement>;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<section ref={sectionRef} aria-labelledby={id} className="border-border-divider border-b px-3 py-3">
			<div className="text-foreground-muted text-dense flex items-center justify-between gap-2 px-1.5 pb-1">
				<h3 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
					{title}
				</h3>
				{note && <span className="tabular-nums">{note}</span>}
			</div>
			{children}
		</section>
	);
}

type Props = {
	open: boolean;
	onClose: () => void;
	chatId: string | null;
	/** The chat is still loading, so an empty plan or context is not known to be empty. */
	loading?: boolean;
	/** Where it was opened: at a section, on Controls, or (null) at the top of the summary. */
	at: ChatPanelPlace | null;
	/** Changes with each ask, so asking again for the same section moves there again. */
	asked: number;
	/** Goes to Controls, or back to the summary. */
	onGo: (at?: ChatPanelPlace) => void;
	plan: PlanStep[];
	/** A reply is being written: a step in progress is worked on; otherwise it reads as to do (`planAtRest`). */
	generating: boolean;
	agents: ReturnType<typeof useSubagents>;
	/** Opens a sub-agent's chat. */
	onOpenAgent: (id: string) => void;
	/** Settles when the stop has been asked for; a failure is reported by the caller. */
	onStopAgent: (id: string) => Promise<void>;
	files: ReturnType<typeof useWorkspaceFiles>;
	/** Code can run here, so a saved chat can have a sandbox; without it there is no Files section. */
	workspace: boolean;
	/** The files were asked for in this chat. Until then Files is a row that asks: listing may start the sandbox. */
	filesAsked: boolean;
	onAskFiles: () => void;
	/** The row to focus once Files is listed: the file that was open in the canvas. */
	focusPath: string | null;
	onFocused: () => void;
	onOpenFile: (entry: WorkspaceEntry) => void;
	/** The latest reading of the chat's context window; null while nothing has been measured. */
	context: ContextReading | null;
	/** How many of the chat's parameters differ from the defaults. */
	changed: number;
	/** What Controls shows (the chat's parameters). */
	controls: ReactNode;
	/** Where its width is kept: a demo keeps its own, apart from the chat's. */
	storageKey?: string;
	/** Focus its heading on opening (the default); a demo that opens by itself does not take the focus. */
	focusOnOpen?: boolean;
};

/**
 * The summary: a section for each thing the chat has. One that is known to
 * be empty is left out (STA-3); one that is loading or failed stays.
 */
function Summary({
	chatId,
	loading,
	at,
	asked,
	onGo,
	plan,
	generating,
	agents,
	onOpenAgent,
	onStopAgent,
	files,
	workspace,
	filesAsked,
	onAskFiles,
	focusPath,
	onFocused,
	onOpenFile,
	context,
	changed,
	controlsRow
}: Omit<Props, 'open' | 'onClose' | 'controls' | 'storageKey' | 'focusOnOpen'> & {
	controlsRow: Ref<HTMLButtonElement>;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const shownPlan = generating ? plan : planAtRest(plan);
	const scroller = useRef<HTMLDivElement>(null);
	const filesSection = useRef<HTMLElement>(null);
	const filesHeading = useRef<HTMLHeadingElement>(null);
	const contextSection = useRef<HTMLElement>(null);
	// `asked` is read so that each ask scrolls, also one for the place it is at.
	useEffect(() => {
		if (!asked) return;
		const box = scroller.current;
		const section = at === 'files' ? filesSection.current : at === 'context' ? contextSection.current : null;
		// Only this list scrolls: `scrollIntoView` could also move a sheet that is still sliding in.
		if (box && section) box.scrollTop += section.getBoundingClientRect().top - box.getBoundingClientRect().top;
	}, [at, asked]);

	const showAgents = agents.loading || agents.failed || agents.rows.length > 0;
	const showFiles = files.saved && workspace;
	const nothing = !shownPlan.length && !showAgents && !showFiles && !context;
	return (
		<div
			ref={scroller}
			className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-4"
			data-testid="activity-summary"
		>
			{nothing && (
				<div className="border-border-divider border-b px-3 py-3">
					{loading ? (
						<div className="flex flex-col gap-2" data-testid="activity-loading" role="status">
							<span className="sr-only">Loading the chat…</span>
							{['a', 'b', 'c'].map((k) => (
								<div key={k} aria-hidden className="bg-surface-3 h-9 animate-pulse rounded-lg" />
							))}
						</div>
					) : (
						<ListEmptyState
							title="Nothing here yet"
							description="As the chat goes on, its plan, sub-agents, files and context use show here."
						/>
					)}
				</div>
			)}
			{shownPlan.length > 0 && (
				<Section title="Plan" note={planCountText(shownPlan)}>
					<PlanSteps plan={shownPlan} />
				</Section>
			)}
			{showAgents && (
				<Section title="Agents" note={agents.running > 0 ? `${agents.running} running` : undefined}>
					<AgentsList
						rows={agents.rows}
						loading={agents.loading}
						failed={agents.failed}
						error={agents.error}
						retrying={agents.retrying}
						onRetry={agents.refetch}
						onOpen={onOpenAgent}
						onStop={onStopAgent}
						limit={FIRST_AGENTS}
					/>
				</Section>
			)}
			{showFiles && (
				<Section title="Files" sectionRef={filesSection} headingRef={filesHeading}>
					{filesAsked ? (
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
							limit={FIRST_FILES}
						/>
					) : (
						<RowButton
							className={ROW}
							onClick={() => {
								onAskFiles();
								// The row goes; the keyboard stays in this section.
								filesHeading.current?.focus();
							}}
						>
							<FolderOpen aria-hidden className="text-foreground-muted size-4 shrink-0" />
							<span className="flex min-w-0 flex-1 flex-col">
								<span>Show files</span>
								<span className="text-caption text-foreground-muted">Starts the chat's sandbox if it has stopped</span>
							</span>
						</RowButton>
					)}
				</Section>
			)}
			{context && (
				<Section title="Context" sectionRef={contextSection}>
					<div className="px-1.5">
						<ContextBreakdown reading={context} />
					</div>
				</Section>
			)}
			<div className="px-3 pt-3">
				<RowButton ref={controlsRow} className={ROW} onClick={() => onGo('controls')}>
					<SlidersHorizontal aria-hidden className="text-foreground-muted size-4 shrink-0" />
					<span className="flex-1">Controls</span>
					<span className="text-foreground-muted text-dense tabular-nums">
						{changed ? `${changed} changed` : 'Defaults'}
					</span>
					<ChevronRight aria-hidden className="text-foreground-muted size-4 shrink-0" />
				</RowButton>
			</div>
		</div>
	);
}

const ROW = 'flex items-center gap-2 px-1.5 py-1.5 pointer-coarse:min-h-11';

/**
 * Activity (docs/plans/app-layout.md): the side panel's occupant beside the
 * canvas (CNV-2), one scrolling summary of the chat: its plan, sub-agents,
 * sandbox files and context use. Controls is a row at its end that opens the
 * chat's parameters in the same panel, with a way back.
 */
export function ChatSidebar({
	open,
	onClose,
	controls,
	storageKey = 'sidePanel.chat',
	focusOnOpen,
	...summary
}: Props) {
	const onControls = summary.at === 'controls';
	const heading = useRef<{ focus: () => void }>(null);
	const controlsRow = useRef<HTMLButtonElement>(null);
	// Going to Controls and back removes the button pressed: the focus goes to the heading, or back to the row (NAV-4).
	const was = useRef(onControls);
	useLayoutEffect(() => {
		if (was.current === onControls) return;
		was.current = onControls;
		const lost = !document.activeElement || document.activeElement === document.body;
		if (!open || !lost) return;
		if (onControls) heading.current?.focus();
		else controlsRow.current?.focus();
	}, [onControls, open]);
	return (
		<SidePanel
			open={open}
			onClose={onClose}
			title="Activity"
			heading={onControls ? 'Controls' : undefined}
			headingRef={heading}
			leading={
				onControls && (
					<Tip content="Back to Activity">
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label="Back to Activity"
							onClick={() => summary.onGo()}
						>
							<ArrowLeft aria-hidden />
						</Button>
					</Tip>
				)
			}
			storageKey={storageKey}
			focusOnOpen={focusOnOpen}
			defaultWidth={384}
			minWidth={320}
		>
			{onControls ? (
				<div className="flex min-h-0 flex-1 flex-col pt-2">{controls}</div>
			) : (
				<Summary {...summary} controlsRow={controlsRow} />
			)}
		</SidePanel>
	);
}
