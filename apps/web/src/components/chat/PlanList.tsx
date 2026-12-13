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

/** Each state's icon and the word a screen reader hears (COL-3: only done is a status colour). */
const STATES: Record<PlanStatus, { icon: typeof Circle; word: string; className: string }> = {
	pending: { icon: Circle, word: 'To do', className: 'text-foreground-muted' },
	in_progress: { icon: CircleDot, word: 'In progress', className: 'text-foreground-strong' },
	completed: { icon: CircleCheck, word: 'Done', className: 'text-success' },
	cancelled: { icon: CircleSlash, word: 'Cancelled', className: 'text-foreground-muted' }
};

type Props = {
	/** The chat the plan belongs to: the collapse choice is kept per chat. Null for a chat not yet saved. */
	chatId: string | null;
	plan: PlanStep[];
	/** A reply is being written: an open plan stays open. */
	generating: boolean;
	/** Phone width: the plan starts collapsed to its header line. */
	phone: boolean;
};

/**
 * The model's plan, pinned above the composer (the `create_tasks` checklist):
 * each step with its state, the one in progress marked, and "3 of 7 done".
 * It collapses to its header; that choice is kept per chat for the tab's
 * session. Without a choice it starts collapsed at phone width, and once
 * every step is finished and no reply is running. With no reply running a
 * step left in progress (a stopped reply) shows as to do.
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
		<section
			aria-label="Plan"
			className="border-border-divider bg-surface-1 mb-1.5 rounded-lg border"
			data-testid="plan-list"
		>
			<Button
				type="button"
				variant="ghost"
				className="h-auto min-h-9 w-full justify-start gap-2 px-3 py-1.5 text-left max-md:min-h-11"
				aria-expanded={!collapsed}
				aria-controls={listId}
				onClick={toggle}
			>
				<ListChecks className="text-foreground-muted size-4" aria-hidden />
				<span>Plan</span>
				<span className="text-foreground-muted font-normal tabular-nums">{count}</span>
				{collapsed && current && (
					<span className="text-foreground-strong min-w-0 flex-1 truncate font-normal">
						<span className="sr-only">In progress: </span>
						{current.content}
					</span>
				)}
				<span className="text-foreground-muted ml-auto" aria-hidden>
					{collapsed ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
				</span>
				<span className="sr-only">{collapsed ? 'Show the steps' : 'Hide the steps'}</span>
			</Button>
			{!collapsed && (
				<ol id={listId} className="text-body max-h-48 overflow-y-auto px-3 pt-0.5 pb-2">
					{plan.map((step) => {
						const state = STATES[step.status];
						const Icon = state.icon;
						return (
							<li
								key={step.id}
								className="flex items-start gap-2 py-1"
								aria-current={step.status === 'in_progress' ? 'step' : undefined}
								data-status={step.status}
							>
								<Icon className={cn('mt-0.5 size-4 shrink-0', state.className)} aria-hidden />
								<span
									className={cn(
										'min-w-0 flex-1 break-words',
										step.status === 'in_progress' && 'text-foreground-strong font-strong',
										step.status === 'completed' && 'text-foreground-muted',
										step.status === 'cancelled' && 'text-foreground-muted line-through'
									)}
								>
									<span className="sr-only">{state.word}: </span>
									{step.content}
								</span>
								{(step.status === 'in_progress' || step.status === 'cancelled') && (
									<span className="text-foreground-muted text-caption mt-0.5 shrink-0" aria-hidden>
										{state.word}
									</span>
								)}
							</li>
						);
					})}
				</ol>
			)}
		</section>
	);
}
