import { CheckCircle2Icon, CircleAlertIcon, CircleHelpIcon, EqualIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { Sparkline } from '@/routes/benchmarks/LivePage';

/** A titled panel on --surface-1 (COL-5), with an optional action at the heading's right. */
export function Panel({
	title,
	description,
	action,
	children,
	className,
	id
}: {
	title: string;
	description?: string;
	action?: ReactNode;
	children: ReactNode;
	className?: string;
	id?: string;
}) {
	const headingId = id ? `${id}-heading` : undefined;
	return (
		<section
			aria-labelledby={headingId}
			className={cn('bg-surface-1 flex min-w-0 flex-col gap-4 rounded-panel border p-4', className)}
		>
			<div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
				<div className="flex min-w-0 flex-col gap-0.5">
					<h2 id={headingId} className="text-title font-title tracking-tight">
						{title}
					</h2>
					{description && <p className="text-foreground-muted text-dense">{description}</p>}
				</div>
				{action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
			</div>
			{children}
		</section>
	);
}

/** A key figure with its unit, what it means, and its sparkline (COL-8's tile). */
export function Kpi({
	title,
	value,
	detail,
	series,
	max,
	unit,
	tone
}: {
	title: string;
	value: string;
	detail: string;
	series: number[];
	max?: number;
	unit: string;
	tone: 1 | 2 | 3 | 4;
}) {
	return (
		<section aria-label={title} className="bg-page flex min-w-0 flex-col gap-1 rounded-panel border p-3">
			<h3 className="text-foreground-muted text-dense">{title}</h3>
			<p className="text-title font-title tabular-nums">{value}</p>
			<p className="text-foreground-muted text-dense">{detail}</p>
			<Sparkline values={series} max={max} label={title} unit={unit} tone={tone} />
		</section>
	);
}

/** How far a job is: a bar with its words beside it, never the bar alone. */
export function Progress({ done, total, label }: { done: number; total: number; label: string }) {
	const pctDone = Math.round((done / total) * 100);
	return (
		<div className="flex flex-col gap-1">
			<div
				role="progressbar"
				aria-label={label}
				aria-valuemin={0}
				aria-valuemax={total}
				aria-valuenow={done}
				aria-valuetext={`${done} of ${total}`}
				className="bg-surface-3 h-2 overflow-hidden rounded-full"
			>
				<div className="bg-brand h-full rounded-full" style={{ width: `${pctDone}%` }} />
			</div>
			<p className="text-foreground-muted text-dense tabular-nums">
				{done} of {total} items graded ({pctDone}%)
			</p>
		</div>
	);
}

const VERDICTS = {
	ahead: { label: 'ahead', variant: 'success', Icon: CheckCircle2Icon },
	better: { label: 'better', variant: 'success', Icon: CheckCircle2Icon },
	tied: { label: 'tied', variant: 'secondary', Icon: EqualIcon },
	'not different': { label: 'not different', variant: 'secondary', Icon: EqualIcon },
	underpowered: { label: 'too few items to tell', variant: 'warning', Icon: CircleHelpIcon },
	worse: { label: 'worse', variant: 'danger', Icon: CircleAlertIcon }
} as const;

/** A comparison's verdict, in Compare's words (COL-3: the word, its colour and an icon). */
export function VerdictBadge({ verdict }: { verdict: keyof typeof VERDICTS }) {
	const v = VERDICTS[verdict];
	return (
		<Badge variant={v.variant}>
			<v.Icon aria-hidden data-icon="inline-start" />
			{v.label}
		</Badge>
	);
}
