import { CircleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
	breakdownShares,
	type ContextLevel,
	type ContextReading,
	contextLevel,
	contextShare,
	levelText,
	percentText,
	shortCount,
	tokensText
} from '@/lib/chat/contextMeter';
import { cn } from '@/lib/utils';

/** The arc's and the alert's colour by how full it is (COL-3: warning from the threshold, danger at the window). */
const LEVEL_COLOUR: Record<ContextLevel, string> = {
	ok: 'text-foreground-muted',
	near: 'text-warning',
	full: 'text-danger'
};
/** The breakdown bar's parts take the series colours in order (COL-8). */
const SERIES = ['bg-series-1', 'bg-series-2', 'bg-series-3', 'bg-series-4', 'bg-series-5'];

const R = 7;
const C = 2 * Math.PI * R;

/** A 20 px ring: the share used as an arc from the top, and the compaction threshold as a tick across the track. */
function Ring({ share, threshold, level }: { share: number; threshold: number | null; level: ContextLevel }) {
	const filled = Math.min(1, share) * C;
	const angle = threshold === null ? null : Math.min(1, threshold) * 2 * Math.PI - Math.PI / 2;
	return (
		<svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden data-testid="context-ring">
			<circle cx="10" cy="10" r={R} fill="none" strokeWidth="2.5" className="stroke-current text-border-divider" />
			<circle
				cx="10"
				cy="10"
				r={R}
				fill="none"
				strokeWidth="2.5"
				strokeDasharray={`${filled} ${C}`}
				transform="rotate(-90 10 10)"
				className={cn('stroke-current', LEVEL_COLOUR[level])}
			/>
			{angle !== null && (
				<line
					x1={10 + (R - 2.5) * Math.cos(angle)}
					y1={10 + (R - 2.5) * Math.sin(angle)}
					x2={10 + (R + 2.5) * Math.cos(angle)}
					y2={10 + (R + 2.5) * Math.sin(angle)}
					strokeWidth="1.5"
					className="stroke-current text-foreground-strong"
					data-testid="context-threshold"
				/>
			)}
		</svg>
	);
}

/** The phone's ring: 32 px, with the percentage inside it. */
function PhoneRing({ share, level }: { share: number; level: ContextLevel }) {
	const r = 14;
	const c = 2 * Math.PI * r;
	return (
		<svg viewBox="0 0 32 32" className="absolute size-8" aria-hidden data-testid="context-ring">
			<circle cx="16" cy="16" r={r} fill="none" strokeWidth="3" className="stroke-current text-border-divider" />
			<circle
				cx="16"
				cy="16"
				r={r}
				fill="none"
				strokeWidth="3"
				strokeLinecap="round"
				strokeDasharray={`${Math.min(1, share) * c} ${c}`}
				transform="rotate(-90 16 16)"
				className={cn('stroke-current', level === 'ok' ? 'text-brand' : LEVEL_COLOUR[level])}
			/>
		</svg>
	);
}

/**
 * How full the current agent's context window is, at a glance: a ring with
 * the share used and the compaction threshold as a tick, and the percentage.
 * Without a known window it shows the tokens used and no ring. With `onOpen`
 * (beside Send) it is a button that opens the breakdown, the chat sidebar's
 * Context tab; without it (a sub-agent's row) it is only a picture with a name.
 * `phone` is the one in the phone's bar: a round button with the number inside the ring.
 */
export function ContextMeter({
	reading,
	onOpen,
	phone = false
}: {
	reading: ContextReading | null;
	onOpen?: () => void;
	phone?: boolean;
}) {
	if (!reading) return null;
	const share = contextShare(reading);
	const level = contextLevel(reading);
	const status = levelText(reading);
	const label = [
		share === null ? `Context: ${tokensText(reading.used)} used` : `Context: ${percentText(share)} of the window used`,
		status
	]
		.filter(Boolean)
		.join('. ');
	if (phone)
		return (
			<Button
				type="button"
				variant="outline"
				size="icon"
				className="text-foreground-strong relative rounded-full tabular-nums"
				// The name holds the text shown (WCAG 2.5.3): "8.9k", not the whole number, which Activity has.
				aria-label={share === null ? `Context: ${shortCount(reading.used)} tokens used` : label}
				aria-description="Opens the Context tab in Activity"
				onClick={onOpen}
				data-testid="context-meter"
				data-level={level}
			>
				{share !== null && <PhoneRing share={share} level={level} />}
				{/* On the number itself: a button on a touch screen sets its own, larger, text size. */}
				<span className="text-caption">
					{share === null ? shortCount(reading.used) : Math.min(999, Math.floor(share * 100))}
				</span>
				{status && (
					<CircleAlert
						className={cn('bg-page absolute -top-1 -right-1 size-4 rounded-full', LEVEL_COLOUR[level])}
						aria-hidden
					/>
				)}
			</Button>
		);
	const glance = (
		<>
			{share !== null && (
				<Ring
					share={share}
					threshold={reading.threshold && reading.window ? reading.threshold / reading.window : null}
					level={level}
				/>
			)}
			{status && <CircleAlert className={cn('size-4', LEVEL_COLOUR[level])} aria-hidden />}
			<span className={cn(share !== null && 'max-sm:sr-only')}>
				{share === null ? reading.used.toLocaleString('en-US') : percentText(share)}
			</span>
		</>
	);

	if (!onOpen)
		return (
			<span
				role="img"
				aria-label={label}
				className="text-foreground-muted text-dense inline-flex items-center gap-1.5 tabular-nums"
				data-testid="context-meter"
				data-level={level}
			>
				{glance}
			</span>
		);
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			className="text-foreground-muted max-md:h-11 max-md:min-w-11 tabular-nums"
			aria-label={label}
			aria-description="Opens the Context tab in Activity"
			onClick={onOpen}
			data-testid="context-meter"
			data-level={level}
		>
			{glance}
		</Button>
	);
}

/**
 * The numbers behind the meter, as Claude Code's `/context` shows them: the
 * tokens used of the window, the request's parts as a stacked bar and a list,
 * and where compaction starts. The chat sidebar's Context tab.
 */
export function ContextBreakdown({ reading }: { reading: ContextReading }) {
	const level = contextLevel(reading);
	const parts = breakdownShares(reading);
	const status = levelText(reading);
	return (
		<div className="flex flex-col gap-3" data-testid="context-breakdown">
			<div className="flex flex-col gap-1">
				<h3 className="text-body font-title">Context window</h3>
				<p className="text-foreground-muted text-dense tabular-nums">
					{reading.window
						? `${reading.used.toLocaleString('en-US')} of ${tokensText(reading.window)} (${percentText(reading.used / reading.window)})`
						: `${tokensText(reading.used)}; the model's window is not known`}
				</p>
			</div>
			{status && (
				<p className={cn('text-dense flex items-center gap-1.5', LEVEL_COLOUR[level])}>
					<CircleAlert className="size-4 shrink-0" aria-hidden />
					{status}
				</p>
			)}
			<div
				className="bg-surface-3 flex h-3 w-full overflow-hidden rounded"
				role="img"
				aria-label={parts.map((p) => `${p.label}: ${tokensText(p.tokens)}`).join(', ')}
			>
				{parts.map((p, i) => (
					<div key={p.key} className={SERIES[i % SERIES.length]} style={{ width: `${p.share * 100}%` }} />
				))}
			</div>
			<ul className="text-dense flex flex-col gap-1">
				{parts.map((p, i) => (
					<li key={p.key} className="flex items-center gap-2">
						<span className={cn('size-2.5 shrink-0 rounded-sm', SERIES[i % SERIES.length])} aria-hidden />
						<span className="min-w-0 flex-1">{p.label}</span>
						<span className="text-foreground-muted tabular-nums">{p.tokens.toLocaleString('en-US')}</span>
					</li>
				))}
			</ul>
			<p className="text-caption text-foreground-muted">
				{reading.threshold
					? `Earlier steps are summarized from ${tokensText(reading.threshold)}. `
					: 'Compaction is off. '}
				{reading.measured ? 'Measured by the model server; the parts are estimates.' : 'Estimated before the request.'}
			</p>
		</div>
	);
}
