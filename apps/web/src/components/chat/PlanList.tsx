import { ChevronDown, ChevronUp, Circle, CircleCheck, CircleDot, CircleSlash, ListChecks } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
	loadPlanCollapsed,
	type PlanStatus,
	type PlanStep,
	planAtRest,
	planCollapsedByDefault,
	planCountText,
	planSummary,
	savePlanCollapsed
} from '@/lib/chat/tasks';
import { cn } from '@/lib/utils';

/** Each state's icon and the word a screen reader hears. The lines are plain grey, as a reply's steps are. */
const STATES: Record<PlanStatus, { icon: typeof Circle; word: string }> = {
	pending: { icon: Circle, word: 'To do' },
	in_progress: { icon: CircleDot, word: 'In progress' },
	completed: { icon: CircleCheck, word: 'Done' },
	cancelled: { icon: CircleSlash, word: 'Cancelled' }
};

/**
 * A plan's steps as lines like a reply's steps: muted, each with its state's
 * icon (and the word, for a screen reader), the step in progress in the
 * normal text colour and named. Above the message box and in the chat
 * sidebar's Plan tab.
 */
export function PlanSteps({ plan, id, className }: { plan: PlanStep[]; id?: string; className?: string }) {
	return (
		<ol id={id} className={cn('text-dense flex flex-col', className)}>
			{plan.map((step) => {
				const state = STATES[step.status];
				const Icon = state.icon;
				const current = step.status === 'in_progress';
				return (
					<li
						key={step.id}
						className={cn('flex items-start gap-2 px-1.5 py-1', current ? 'text-foreground' : 'text-foreground-muted')}
						aria-current={current ? 'step' : undefined}
						data-status={step.status}
					>
						<Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
						<span className={cn('min-w-0 flex-1 break-words', step.status === 'cancelled' && 'line-through')}>
							<span className="sr-only">{state.word}: </span>
							{step.content}
						</span>
						{(current || step.status === 'cancelled') && (
							<span className="text-foreground-muted text-caption mt-0.5 shrink-0" aria-hidden>
								{state.word}
							</span>
						)}
					</li>
				);
			})}
		</ol>
	);
}

type Props = {
	/** The chat the plan belongs to: the collapse choice is kept per chat. Null for a chat not yet saved. */
	chatId: string | null;
	plan: PlanStep[];
	/** A reply is being written: an open plan stays open. */
	generating: boolean;
	/** Phone width: the plan starts collapsed to its first line. */
	phone: boolean;
};

/**
 * The model's plan, pinned above the composer (the `create_tasks` checklist),
 * as plain grey lines like a reply's steps: "Plan · 3 of 7 done", then each
 * step with its state, the one in progress marked. The first line collapses
 * it; that choice is kept per chat for the tab's session. Without a choice it
 * starts collapsed at phone width, and once every step is finished and no
 * reply is running. With no reply running a step left in progress (a stopped
 * reply) shows as to do.
 */
export function PlanList({ chatId, plan: stored, generating, phone }: Props) {
	const listId = useId();
	// With no reply running nothing is in progress: a step a stopped reply left so reads as to do.
	const plan = generating ? stored : planAtRest(stored);
	// The choice made here, with the chat it was made in: another chat's never applies, even for one render.
	const [made, setMade] = useState<{ chatId: string | null; collapsed: boolean } | null>(null);
	if (!plan.length) return null;

	const chosen = made && made.chatId === chatId ? made.collapsed : chatId ? loadPlanCollapsed(chatId) : null;
	const collapsed = chosen ?? planCollapsedByDefault(plan, generating, phone);
	const { current } = planSummary(plan);
	const count = planCountText(plan);
	const toggle = () => {
		const next = !collapsed;
		setMade({ chatId, collapsed: next });
		if (chatId) savePlanCollapsed(chatId, next);
	};

	return (
		<section aria-label="Plan" className="mb-1.5" data-testid="plan-list">
			<Button
				type="button"
				variant="ghost"
				size="sm"
				// Open, it stays a plain line: no ghost button's expanded fill, which would make it a header bar.
				className="text-foreground-muted aria-expanded:text-foreground-muted w-full justify-start gap-2 px-1.5 text-left font-normal aria-expanded:bg-transparent aria-expanded:hover:bg-muted max-md:min-h-11"
				aria-expanded={!collapsed}
				aria-controls={listId}
				onClick={toggle}
			>
				<ListChecks className="size-4 shrink-0" aria-hidden />
				<span className="shrink-0">Plan</span>
				<span className="shrink-0" aria-hidden>
					·
				</span>
				<span className="shrink-0 tabular-nums">{count}</span>
				{collapsed && current && (
					<span className="text-foreground min-w-0 flex-1 truncate">
						<span className="sr-only">In progress: </span>
						{current.content}
					</span>
				)}
				<span className="ml-auto shrink-0" aria-hidden>
					{collapsed ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
				</span>
				<span className="sr-only">{collapsed ? 'Show the steps' : 'Hide the steps'}</span>
			</Button>
			{!collapsed && (
				<PlanSteps id={listId} plan={plan} className="border-border ml-3 max-h-48 overflow-y-auto border-l pl-2" />
			)}
		</section>
	);
}
