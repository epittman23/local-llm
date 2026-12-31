import { Ban, CircleAlert, CircleCheck, Loader2, type LucideIcon, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { ContextMeter } from '@/components/chat/ContextMeter';
import { STEP_ICONS } from '@/components/chat/ReplySteps';
import { ListEmptyState } from '@/components/common/ListChrome';
import { LoadFailed } from '@/components/common/LoadFailed';
import { ShowMore } from '@/components/common/ShowMore';
import { Button } from '@/components/ui/button';
import { RowButton } from '@/components/ui/row-button';
import {
	durationText,
	lastStepLine,
	modeWord,
	type Subagent,
	type SubagentState,
	stateWord
} from '@/lib/chat/subagents';
import { cn } from '@/lib/utils';
import { shownTime } from '@/lib/utils/dates';

/** A state's icon and colour (COL-3): success for done, danger for failed, the text colours otherwise. */
const STATE_LOOK: Record<SubagentState, { icon: LucideIcon; className: string; spin?: boolean }> = {
	running: { icon: Loader2, className: 'text-foreground-strong', spin: true },
	done: { icon: CircleCheck, className: 'text-success' },
	failed: { icon: CircleAlert, className: 'text-danger' },
	cancelled: { icon: Ban, className: 'text-foreground-muted' }
};

/** The state as a word with its icon: never the colour alone (COL-3). */
export function SubagentStateWord({ state }: { state: SubagentState }) {
	const { icon: Icon, className, spin } = STATE_LOOK[state];
	return (
		<span className={cn('flex shrink-0 items-center gap-1 font-strong', className)} data-state={state}>
			<Icon className={cn('size-3.5', spin && 'animate-spin motion-reduce:animate-none')} aria-hidden />
			{stateWord(state)}
		</span>
	);
}

function AgentRow({
	row,
	onOpen,
	onStop
}: {
	row: Subagent;
	onOpen: (id: string) => void;
	onStop: (id: string) => Promise<void>;
}) {
	const [stopping, setStopping] = useState(false);
	const running = row.state === 'running';
	const step = lastStepLine(row.lastStep, running);
	const StepIcon = step ? (step.kind === 'text' ? MessageSquare : STEP_ICONS[step.kind]) : null;
	const started = row.startedAt ? shownTime(row.startedAt) : null;
	const task = row.task || 'Sub-agent';
	const stop = async () => {
		if (stopping) return;
		setStopping(true);
		try {
			await onStop(row.id);
		} finally {
			setStopping(false);
		}
	};
	return (
		<li
			className="border-border-divider flex items-start gap-2 border-b py-2 last:border-b-0"
			data-testid="subagent-row"
		>
			<RowButton className="flex min-w-0 flex-1 flex-col gap-1 px-2 py-1.5" onClick={() => onOpen(row.id)}>
				<span className="font-strong truncate" title={task}>
					{task}
				</span>
				<span className="text-caption text-foreground-muted flex flex-wrap items-center gap-x-2 gap-y-1">
					<SubagentStateWord state={row.state} />
					<span>{modeWord(row.mode)}</span>
					{/* The time is not part of the row's name (A11Y-2); the exact start is on hover (DAT-5). */}
					<span aria-hidden className="tabular-nums">
						{started && (
							<>
								Started{' '}
								<time dateTime={started.iso} title={started.exact}>
									{started.label}
								</time>
								{' · '}
							</>
						)}
						{durationText(row.duration)}
					</span>
				</span>
				{step && StepIcon && (
					<span className="text-dense text-foreground-muted flex min-w-0 items-center gap-1.5">
						<StepIcon className="size-3.5 shrink-0" aria-hidden />
						<span className="min-w-0 truncate" title={step.title}>
							{step.title}
						</span>
					</span>
				)}
			</RowButton>
			<div className="flex shrink-0 flex-col items-end gap-1">
				<ContextMeter reading={row.context} />
				{running && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-label={`Stop ${task}`}
						aria-busy={stopping}
						disabled={stopping}
						onClick={() => void stop()}
					>
						{stopping && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}
						{stopping ? 'Stopping…' : 'Stop'}
					</Button>
				)}
			</div>
		</li>
	);
}

/**
 * Activity's Agents section (docs/plans/chat-visibility.md, Phase 3): one row per
 * sub-agent, newest first. A row opens the sub-agent's chat; a running one
 * can be stopped. Loading, empty and failed are shown in place (STA-1).
 */
export function AgentsList({
	rows,
	loading,
	failed,
	error,
	retrying,
	onRetry,
	onOpen,
	onStop,
	limit
}: {
	rows: Subagent[];
	loading: boolean;
	failed: boolean;
	error?: unknown;
	retrying?: boolean;
	onRetry: () => void;
	onOpen: (id: string) => void;
	/** Settles when the stop has been asked for; a failure is reported by the caller. */
	onStop: (id: string) => Promise<void>;
	/** Show this many rows, and every one that runs or ran while it was shown, with Show all for the rest. */
	limit?: number;
}) {
	const [all, setAll] = useState(false);
	// A row shown because it ran stays when it ends: its outcome is read there, and the focus may be in it.
	const [ran, setRan] = useState<ReadonlySet<string>>(new Set());
	const started = rows.filter((row) => row.state === 'running' && !ran.has(row.id));
	if (started.length) setRan(new Set([...ran, ...started.map((row) => row.id)]));
	if (loading)
		return (
			<div className="flex flex-col gap-2 py-2" data-testid="agents-loading">
				<p className="sr-only">Loading sub-agents…</p>
				{['a', 'b', 'c'].map((k) => (
					<div key={k} aria-hidden className="bg-surface-3 h-16 animate-pulse rounded-lg" />
				))}
			</div>
		);
	if (failed) return <LoadFailed what="the sub-agents" error={error} onRetry={onRetry} retrying={retrying} />;
	if (!rows.length)
		return (
			<ListEmptyState
				title="No sub-agents in this chat yet"
				description="A model can hand part of a task to a sub-agent, which works in a chat of its own. Each one shows here as it starts."
			/>
		);
	const shown = all || !limit ? rows : rows.filter((row, i) => i < limit || ran.has(row.id));
	return (
		<div className="flex flex-col">
			<ul className="flex flex-col" aria-label="Sub-agents">
				{shown.map((row) => (
					<AgentRow key={row.id} row={row} onOpen={onOpen} onStop={onStop} />
				))}
			</ul>
			{(all || shown.length < rows.length) && <ShowMore all={all} total={rows.length} onToggle={() => setAll(!all)} />}
		</div>
	);
}
