// The plan a model makes with the `create_tasks` tool and follows with
// `update_task`: a checklist stored on the chat row (`chat.tasks`) and sent as
// `chat:message:tasks` events while a reply runs. Called the "plan" in the
// interface and in the chat page's state, because `taskIds` there already
// means the chat's running jobs.

export type PlanStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export type PlanStep = { id: string; content: string; status: PlanStatus };

const STATUSES = new Set<PlanStatus>(['pending', 'in_progress', 'completed', 'cancelled']);

/**
 * The plan from a stored or streamed task list. Anything that is not a list
 * gives an empty plan; steps without text are dropped, and an unknown status
 * reads as pending, as the server's `create_tasks` stores it.
 */
export function parsePlan(raw: unknown): PlanStep[] {
	if (!Array.isArray(raw)) return [];
	const steps: PlanStep[] = [];
	const seen = new Set<string>();
	raw.forEach((item, i) => {
		if (!item || typeof item !== 'object') return;
		const r = item as Record<string, unknown>;
		const content = typeof r.content === 'string' ? r.content.trim() : '';
		if (!content) return;
		const status = String(r.status ?? '').toLowerCase() as PlanStatus;
		let id = r.id == null || r.id === '' ? String(i + 1) : String(r.id);
		// Ids are the model's labels and may repeat; the list needs each once.
		while (seen.has(id)) id = `${id}#${i + 1}`;
		seen.add(id);
		steps.push({
			id,
			content,
			status: STATUSES.has(status) ? status : 'pending'
		});
	});
	return steps;
}

/**
 * The plan as shown with no reply running: a step still `in_progress` was cut off (Stop, a failure, or a sub-agent
 * stopped from the Agents section), so nothing is working on it and it reads as to do. The stored plan is untouched, so
 * a reply that continues it picks the step up where it was.
 */
export const planAtRest = (plan: PlanStep[]): PlanStep[] =>
	plan.some((s) => s.status === 'in_progress')
		? plan.map((s) => (s.status === 'in_progress' ? { ...s, status: 'pending' } : s))
		: plan;

export type PlanSummary = { total: number; done: number; cancelled: number; current: PlanStep | null };

/** Counts for the header: steps finished ("done" counts completed only) and the step in progress. */
export function planSummary(plan: PlanStep[]): PlanSummary {
	return {
		total: plan.length,
		done: plan.filter((s) => s.status === 'completed').length,
		cancelled: plan.filter((s) => s.status === 'cancelled').length,
		current: plan.find((s) => s.status === 'in_progress') ?? null
	};
}

/** Whether any step is still to do or under way. A plan with none left is finished. */
export const planUnfinished = (plan: PlanStep[]) =>
	plan.some((s) => s.status === 'pending' || s.status === 'in_progress');

/** "3 of 7 done", with the cancelled ones named when there are any. */
export function planCountText(plan: PlanStep[]): string {
	const { total, done, cancelled } = planSummary(plan);
	const base = `${done} of ${total} done`;
	return cancelled ? `${base}, ${cancelled} cancelled` : base;
}

// Whether a chat's plan is collapsed, kept per chat for the browser tab's
// session (as drafts are). Storage can be missing or refuse: then the default
// applies and nothing fails.
const PREFIX = 'chat-plan-collapsed:';

/** The collapse choice made in this tab for a chat, or null when none was made. */
export function loadPlanCollapsed(chatId: string): boolean | null {
	try {
		const v = sessionStorage.getItem(PREFIX + chatId);
		return v === null ? null : v === '1';
	} catch {
		return null;
	}
}

/** Keeps the collapse choice for a chat. */
export function savePlanCollapsed(chatId: string, collapsed: boolean): void {
	try {
		sessionStorage.setItem(PREFIX + chatId, collapsed ? '1' : '0');
	} catch {
		// Storage refused: the choice is simply not kept.
	}
}

/**
 * Whether the list starts collapsed when no choice was made: at phone width
 * always, and otherwise once nothing is left to do and no reply is running.
 */
export const planCollapsedByDefault = (plan: PlanStep[], generating: boolean, phone: boolean) =>
	phone || (!generating && !planUnfinished(plan));

/** Whether the list shows at all: there is a plan. A finished one stays, collapsed, until the next replaces it. */
export const planShown = (plan: PlanStep[]) => plan.length > 0;
