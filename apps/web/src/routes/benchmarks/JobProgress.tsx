import { SquareIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { routePaths } from '@/routes/routePaths';
import { benchmarkName } from './compareFormat';
import { OutcomeBadge } from './OutcomeBadge';
import { Panel } from './serverParts';
import { formatDuration, passText, runProgress } from './testsFormat';
import type { ItemEvent, TestsJob } from './useTestsJob';

const FAILURE = /^(fail_.*|no_code|no_answer|timeout|context_limit)$/;

const seconds = (ms: number) => (ms / 1000).toLocaleString('en', { maximumFractionDigits: ms < 10_000 ? 1 : 0 });

/** What a job that grades items has done so far: a bar, the numbers, a count of each outcome, and the answers. */
export function JobProgress({ job }: { job: TestsJob }) {
	const { log, running, elapsedMs, now } = job;
	const checking = log.job === 'selfcheck';
	const progress = runProgress(log.items, log.total, elapsedMs);
	const passWord = checking ? 'reference solutions pass' : 'passed';
	const counts = [...new Set(log.items.map((item) => item.outcome))].map(
		(outcome) => [outcome, log.items.filter((item) => item.outcome === outcome).length] as const
	);
	return (
		<section aria-label="Progress" className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
			<div className="flex min-w-0 flex-col gap-4">
				{progress.total > 0 && (
					<div
						role="progressbar"
						aria-label={checking ? 'Self-check progress' : 'Run progress'}
						aria-valuemin={0}
						aria-valuemax={progress.total}
						aria-valuenow={progress.done}
						aria-valuetext={`${progress.done} of ${progress.total} items`}
						className="bg-surface-3 h-2 w-full overflow-hidden rounded-full"
					>
						<div
							className="bg-foreground-muted h-full rounded-full transition-[width]"
							style={{ width: `${Math.min(100, (progress.done / progress.total) * 100)}%` }}
						/>
					</div>
				)}
				<p className="text-dense tabular-nums">
					{running && !progress.total ? (
						'Preparing the items…'
					) : (
						<>
							{progress.done} of {progress.total || '–'} items ·{' '}
							{passText(progress.passed, progress.attempted, passWord)}
							{progress.skipped > 0 && ` · ${progress.skipped} skipped, not counted`}
						</>
					)}
					{log.startedAt !== null && ` · ${formatDuration(elapsedMs)} elapsed`}
					{running && progress.leftMs !== null && ` · about ${formatDuration(progress.leftMs)} left`}
					{log.window && ` · release-date window ${log.window}`}
				</p>
				{log.skipped > 0 && (
					<p className="text-foreground-muted text-dense">
						{log.skipped.toLocaleString('en')} problems were left out of the draw: they can't be graded on this machine.
					</p>
				)}
				{running && log.asking && (
					<p className="text-dense">
						Now answering <span className="font-mono break-all">{log.asking.item_id}</span>, for{' '}
						<span className="tabular-nums">{formatDuration(now - log.asking.at)}</span>.
					</p>
				)}
				{counts.length > 0 && (
					<ul aria-label="Graded so far" className="flex flex-col gap-2">
						{counts.map(([outcome, n]) => (
							<li key={outcome} className="flex items-center justify-between gap-4">
								<OutcomeBadge outcome={outcome} />
								<span className="tabular-nums">{n}</span>
							</li>
						))}
					</ul>
				)}
			</div>
			<LatestAnswers items={log.items} chat={Boolean(log.asked.model_entry)} />
		</section>
	);
}

/** The graded items, newest first. Tool calls are a chat's: a bare answer has none to make. */
function LatestAnswers({ items, chat }: { items: ItemEvent[]; chat: boolean }) {
	const [failuresOnly, setFailuresOnly] = useState(false);
	const shown = (failuresOnly ? items.filter((item) => FAILURE.test(item.outcome)) : items).toReversed();
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
				<h3 className="font-strong">Latest answers</h3>
				<div className="flex items-center gap-2">
					<Checkbox
						id="tests-failures-only"
						checked={failuresOnly}
						onCheckedChange={(checked) => setFailuresOnly(checked === true)}
					/>
					<Label htmlFor="tests-failures-only" className="text-dense font-normal">
						Show failures only
					</Label>
				</div>
			</div>
			{shown.length === 0 ? (
				<p className="text-foreground-muted text-dense">
					{failuresOnly && items.length ? 'No failures so far.' : 'No items yet.'}
				</p>
			) : (
				<Table
					aria-label="Latest answers"
					stickyHeader
					maxHeight="60dvh"
					className="[--table-surface:var(--surface-1)]"
				>
					<TableHeader>
						<TableRow>
							<TableHead scope="col" className="text-right">
								#
							</TableHead>
							<TableHead scope="col">Item</TableHead>
							<TableHead scope="col">Outcome</TableHead>
							{chat && (
								<TableHead scope="col" className="text-right">
									Tool calls
								</TableHead>
							)}
							<TableHead scope="col" className="text-right">
								Time, s
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{shown.map((item) => (
							<TableRow key={item.n}>
								<TableCell className="text-foreground-muted text-right tabular-nums">{item.n}</TableCell>
								<TableCell>
									<span className="font-mono">{item.item_id}</span>
									<span className="text-foreground-muted text-caption block">{benchmarkName(item.benchmark)}</span>
								</TableCell>
								<TableCell className="max-w-64 whitespace-normal">
									<OutcomeBadge outcome={item.outcome} />
									{item.reason && (
										<span className="text-foreground-muted text-caption mt-1 block break-words">{item.reason}</span>
									)}
								</TableCell>
								{chat && <TableCell className="text-right tabular-nums">{item.tool_calls ?? '–'}</TableCell>}
								<TableCell className="text-right tabular-nums">
									{item.wall_ms == null ? '–' : seconds(item.wall_ms)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</div>
	);
}

/** Stop, for whichever job is running, with why it failed beside it (FBK-1). */
export function StopJob({ job, label }: { job: TestsJob; label: string }) {
	return (
		<>
			{job.cancelError && (
				<p role="alert" className="text-danger text-dense">
					Couldn't stop it: {job.cancelError}
				</p>
			)}
			<Button variant="outline" disabled={job.cancelling || !job.running} onClick={() => job.cancel()}>
				<SquareIcon aria-hidden data-icon="inline-start" />
				{job.cancelling ? 'Stopping…' : label}
			</Button>
		</>
	);
}

/**
 * The test run: while it goes on it takes the place of the forms, and once it
 * has ended it stays above them, with why it ended and where its answers are.
 */
export function RunPanel({ job, entryName }: { job: TestsJob; entryName: (id: string) => string }) {
	const { log, running } = job;
	const { asked } = log;
	const who = asked.model_entry ? entryName(asked.model_entry) : (log.model ?? 'the served model');
	const how = asked.model_entry
		? `As a chat, ${asked.target === 'cloud' ? "on the entry's own provider" : 'on this machine'}`
		: `Bare model${asked.system ? `, with ${asked.system}` : ''}`;
	const what = [
		asked.tier,
		asked.benchmarks ? asked.benchmarks.map(benchmarkName).join(', ') : 'every benchmark',
		asked.time_limit_s ? `${asked.time_limit_s / 60} min per item` : null
	].filter(Boolean);
	return (
		<Panel
			id="job"
			title={running || job.busy ? `Tests on ${who}` : `Last run, on ${who}`}
			description={`${how}. ${what.join(' · ')}.`}
			action={
				<>
					{!running && log.done && <Badge variant="secondary">{log.done.cancelled ? 'Stopped' : 'Finished'}</Badge>}
					{log.suiteRunId && (
						<Button asChild variant="outline">
							<Link to={`${routePaths.benchmarksAnswers}?run=${encodeURIComponent(log.suiteRunId)}`}>
								Open in Answers
							</Link>
						</Button>
					)}
					{job.busy && <StopJob job={job} label="Stop tests" />}
				</>
			}
		>
			{log.error && (
				<p role="alert" className="text-danger text-dense">
					{log.error}
				</p>
			)}
			<JobNotes notes={log.notes} />
			{(job.busy || log.items.length > 0 || log.done) && <JobProgress job={job} />}
		</Panel>
	);
}

export function JobNotes({ notes }: { notes: string[] }) {
	if (!notes.length) return null;
	return (
		<ul className="text-foreground-muted text-dense flex flex-col gap-0.5" aria-label="Job notes">
			{notes.map((line) => (
				<li key={line}>{line}</li>
			))}
		</ul>
	);
}
