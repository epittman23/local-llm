import { CheckIcon, CopyIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useCopy } from '@/lib/ui/useCopy';

/** One part of the Server page: its name, one line on it, and its actions at the right. */
export function Panel({
	id,
	title,
	description,
	action,
	children
}: {
	id: string;
	title: string;
	description: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section
			aria-labelledby={`${id}-heading`}
			className="bg-surface-1 flex min-w-0 flex-col gap-4 rounded-panel border p-4"
		>
			<div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
				<div className="flex min-w-0 flex-[1_1_20rem] flex-col gap-0.5">
					<h2 id={`${id}-heading`} className="text-title font-title tracking-tight">
						{title}
					</h2>
					<p className="text-foreground-muted text-dense">{description}</p>
				</div>
				{action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
			</div>
			{children}
		</section>
	);
}

/** Facts in a row that wraps, each with its label before it. */
export function Facts({ children }: { children: ReactNode }) {
	return <dl className="flex flex-wrap items-center gap-x-6 gap-y-2">{children}</dl>;
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 items-center gap-2">
			<dt className="text-foreground-muted text-dense shrink-0">{label}</dt>
			<dd className="flex min-h-6 min-w-0 flex-wrap items-center gap-2 break-words tabular-nums">{children}</dd>
		</div>
	);
}

/** Text to copy whole, in a frame, with a button that names what it copies (DAT-4). */
export function CopyText({ text, what, busy }: { text: string; what: string; busy?: boolean }) {
	const { copied, copy } = useCopy();
	return (
		<div className="bg-page flex flex-wrap items-start gap-2 rounded-lg border p-3">
			<code aria-busy={busy || undefined} className="text-dense min-w-0 flex-[1_1_16rem] font-mono break-words">
				{text}
			</code>
			<Button size="sm" variant="ghost" onClick={() => copy(text, what)}>
				{copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
				{copied ? 'Copied' : `Copy ${what}`}
			</Button>
		</div>
	);
}
