import { ActivityIcon, CircleDashedIcon, PlayIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { OutcomeBadge } from '@/routes/benchmarks/OutcomeBadge';
import { ciText, JOB, LEADERS, pct, RECENT, SERVED } from './fixtures';
import { useMockState, useNextHref } from './NextLayout';
import { Panel, Progress, VerdictBadge } from './parts';

const TONE_TEXT = {
	success: 'text-success',
	warning: 'text-warning',
	danger: 'text-danger',
	secondary: 'text-foreground-muted'
} as const;

/** The section's first page: what is running now, who leads each tier, and what happened lately. */
export function OverviewPage() {
	const [state] = useMockState();
	const href = useNextHref();

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-end justify-between gap-4">
				<div className="flex flex-col gap-1">
					<h2 className="text-heading font-title tracking-tight">Overview</h2>
					<p className="text-foreground-muted">
						What is running, which configuration leads each benchmark, and what ran lately.
					</p>
				</div>
				<Button asChild>
					<Link to={href('/run')}>
						<PlayIcon aria-hidden data-icon="inline-start" />
						{state === 'testing' ? 'Open the run' : 'Start a run'}
					</Link>
				</Button>
			</div>

			<div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
				<NowPanel />
				<Panel id="recent" title="Recent" description="The last runs and searches, newest first.">
					<ul className="-mx-2 flex flex-col">
						{RECENT.map((r) => (
							<li key={`${r.kind}-${r.what}-${r.when}`}>
								<Link
									to={`${r.to}${r.to.includes('?') ? '&' : '?'}state=${state}`}
									className="hover:bg-surface-3 flex flex-col gap-0.5 rounded-lg px-2 py-2"
								>
									<span className="flex items-baseline justify-between gap-2">
										<span className="font-strong">
											{r.kind}: {r.what}
										</span>
										<span className="text-foreground-muted text-caption shrink-0">{r.when}</span>
									</span>
									<span className={`${TONE_TEXT[r.tone]} text-dense`}>{r.result}</span>
								</Link>
							</li>
						))}
					</ul>
				</Panel>
			</div>
			<Panel
				id="leaders"
				title="Leaders by tier"
				description="The best pass rate per tier and benchmark, against the next-best configuration. Pass rates are percentages with their 95% interval."
			>
				<Table aria-label="Leaders by tier" stickyFirstColumn>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">Tier and benchmark</TableHead>
							<TableHead scope="col">Leader</TableHead>
							<TableHead scope="col" className="text-right">
								Pass rate, %
							</TableHead>
							<TableHead scope="col" className="text-right">
								Passes per minute
							</TableHead>
							<TableHead scope="col" className="text-right">
								Since last run, pts
							</TableHead>
							<TableHead scope="col">Against the next best</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{LEADERS.map((l) => (
							<TableRow key={`${l.tier}-${l.benchmark}`}>
								<TableCell>
									<Link
										to={href('/results', { tier: l.tier, benchmark: l.benchmark })}
										className="text-brand font-strong underline-offset-4 hover:underline"
									>
										{l.benchmark}
									</Link>
									<span className="text-foreground-muted text-dense block">{l.tier}</span>
								</TableCell>
								<TableCell>
									{l.config}
									<span className="text-foreground-muted text-dense block font-mono">{l.configId}</span>
								</TableCell>
								<TableCell className="text-right tabular-nums">
									{pct(l.rate)}
									<span className="text-foreground-muted text-dense block">{ciText(l.ci)}</span>
								</TableCell>
								<TableCell className="text-right tabular-nums">{l.ppm.toFixed(2)}</TableCell>
								<TableCell className="text-right tabular-nums">
									{l.change === null
										? '–'
										: `${l.change > 0 ? '+' : l.change < 0 ? '−' : ''}${Math.abs(l.change * 100).toFixed(1)}`}
								</TableCell>
								<TableCell>
									<div className="flex flex-col items-start gap-1">
										<VerdictBadge verdict={l.verdict} />
										<span className="text-foreground-muted text-dense">
											vs {l.runnerUp} · {l.lastRun}
										</span>
									</div>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Panel>
		</div>
	);
}

function NowPanel() {
	const [state] = useMockState();

	if (state === 'idle') {
		return (
			<Panel id="now" title="Now" description="Nothing is served and no job is running.">
				<div className="flex flex-wrap items-center gap-3">
					<Badge variant="secondary">
						<CircleDashedIcon aria-hidden data-icon="inline-start" />
						Nothing running
					</Badge>
					<p className="text-foreground-muted text-dense">
						The last run was qwen4 on smoke, 2 days ago: 7 of 8 passed.
					</p>
				</div>
			</Panel>
		);
	}

	return (
		<Panel id="now" title="Now">
			<dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)]">
				<dt className="text-foreground-muted">Model</dt>
				<dd className="flex flex-wrap items-center gap-2">
					<Badge variant="success">
						<ActivityIcon aria-hidden data-icon="inline-start" />
						Serving
					</Badge>
					<span className="font-strong">
						{SERVED.profile} v{SERVED.version}
					</span>
					<span className="font-mono text-dense">{SERVED.configId}</span>
					<span className="text-foreground-muted text-dense">since {SERVED.since}</span>
				</dd>
				<dt className="text-foreground-muted">Job</dt>
				<dd>
					{state === 'testing' ? (
						<div className="flex max-w-[40rem] flex-col gap-3">
							<p>
								Tests on <span className="font-strong">{JOB.tier}</span>: {JOB.benchmarks.join(', ')}. Running{' '}
								{JOB.elapsed}, {JOB.left} left.
							</p>
							<Progress done={JOB.graded} total={JOB.total} label="Tests progress" />
							<div className="flex flex-wrap gap-2">
								{JOB.counts.map((c) => (
									<span key={c.outcome} className="inline-flex items-center gap-1">
										<OutcomeBadge outcome={c.outcome} />
										<span className="tabular-nums text-dense">{c.n}</span>
									</span>
								))}
							</div>
						</div>
					) : (
						<p className="text-foreground-muted">No job. Start tests or a tune on Run.</p>
					)}
				</dd>
			</dl>
		</Panel>
	);
}
