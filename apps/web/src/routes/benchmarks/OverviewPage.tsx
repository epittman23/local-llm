import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleDashedIcon, PlayIcon } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router';
import { LoadFailed } from '@/components/common/LoadFailed';
import { TableSkeleton } from '@/components/common/TableSkeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
	type AnswerGroup,
	getLeaders,
	getRecent,
	getTestOptions,
	type Leader,
	type LeaderSetup,
	type RecentEntry
} from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { shownTime } from '@/lib/utils/dates';
import { routePaths } from '@/routes/routePaths';
import { chipState } from './BenchmarksLayout';
import { VerdictBadge } from './CompareBlocks';
import { formatInterval, formatRate } from './compareFormat';
import { OutcomeBadge } from './OutcomeBadge';
import { SWEEP_STATUS } from './PrescreenPage';
import { VERDICTS } from './TunePage';
import { formatDuration, orderTiers, passText } from './testsFormat';
import { type BenchmarksStatus, useBenchmarksStatus } from './useBenchmarksStatus';

/** The tier Leaders opens on: enough items per benchmark to tell setups apart, and not the many hours of full. */
const DEFAULT_TIER = 'standard';

const GROUP_LABEL: Record<AnswerGroup, string> = {
	chat: 'Local, as a chat',
	bare: 'Local, bare model',
	cloud: 'Cloud, as a chat'
};

/** Which job is running, so one that replaced another is told apart from it. */
const jobKey = ({ tests, retrieval, prescreen, tune }: BenchmarksStatus): string =>
	JSON.stringify([
		!!prescreen?.running && (prescreen.active?.sweep_id ?? true),
		!!tune?.running && (tune.running_sweep ?? true),
		!!tests?.active && (tests.started_at ?? true),
		!!retrieval?.active && (retrieval.started_at ?? true)
	]);

/** The section's first page: what is running, who leads each benchmark, and what ran lately (#1254). */
export function OverviewPage() {
	const status = useBenchmarksStatus();
	const running = chipState(status);
	const client = useQueryClient();

	// A job that ends changes both lists; nothing else does, so they are not
	// polled. Another may have started between two polls, so the job is told
	// by its identity, not by whether one runs.
	const job = running ? jobKey(status) : null;
	const was = useRef<string | null>(null);
	useEffect(() => {
		if (was.current && was.current !== job) client.invalidateQueries({ queryKey: ['overview'] });
		was.current = job;
	}, [job, client]);

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-end justify-between gap-4">
				<div className="flex min-w-0 flex-col gap-1">
					<h2 className="text-heading font-title tracking-tight">Overview</h2>
					<p className="text-foreground-muted">What is running, what leads each benchmark, and what ran lately.</p>
				</div>
				{running?.to ? (
					<Button asChild>
						<Link to={running.to}>Open the running job</Link>
					</Button>
				) : (
					!running && (
						<Button asChild>
							<Link to={routePaths.benchmarksTests}>
								<PlayIcon aria-hidden data-icon="inline-start" />
								Set up a run
							</Link>
						</Button>
					)
				)}
			</div>
			<div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
				<div className="flex min-w-0 flex-col gap-6">
					<NowPanel status={status} />
					<LeadersPanel />
				</div>
				<RecentPanel />
			</div>
		</div>
	);
}

function Panel({
	id,
	title,
	description,
	action,
	children
}: {
	id: string;
	title: string;
	description?: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section
			aria-labelledby={`${id}-heading`}
			className="bg-surface-1 rounded-panel flex min-w-0 flex-col gap-4 border p-4"
		>
			<div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
				<div className="flex min-w-0 flex-col gap-0.5">
					<h3 id={`${id}-heading`} className="text-title font-title tracking-tight">
						{title}
					</h3>
					{description && <p className="text-foreground-muted text-dense">{description}</p>}
				</div>
				{action}
			</div>
			{children}
		</section>
	);
}

/** How far a job is: a bar with its words under it, never the bar alone. */
function Progress({ done, total, noun, extra }: { done: number; total: number; noun: string; extra?: string }) {
	return (
		<div className="flex flex-col gap-1">
			<div
				role="progressbar"
				aria-label="Job progress"
				aria-valuemin={0}
				aria-valuemax={total}
				aria-valuenow={done}
				aria-valuetext={`${done} of ${total} ${noun}`}
				className="bg-surface-3 h-2 w-full overflow-hidden rounded-full"
			>
				<div
					className="bg-foreground-muted h-full rounded-full"
					style={{ width: `${Math.min(100, (done / total) * 100)}%` }}
				/>
			</div>
			<p className="text-foreground-muted text-dense tabular-nums">
				{done.toLocaleString('en')} of {total.toLocaleString('en')} {noun}
				{extra}
			</p>
		</div>
	);
}

/** "· 12 min elapsed · about 40 min left", at the mean pace so far; the time left needs something done to go by. */
function paceText(startedAt: number | null | undefined, done: number, total: number): string {
	if (!startedAt) return '';
	const elapsed = Math.max(0, Date.now() - startedAt);
	const left = done > 0 && done < total ? ` · about ${formatDuration((elapsed / done) * (total - done))} left` : '';
	return ` · ${formatDuration(elapsed)} elapsed${left}`;
}

function NowPanel({ status }: { status: BenchmarksStatus }) {
	const recent = useRecent();
	const { tests, retrieval, prescreen, tune } = status;
	const job = chipState(status);

	if (status.jobsPending) {
		return (
			<Panel id="now" title="Now">
				<span aria-hidden className="bg-surface-3 block h-6 w-64 max-w-full animate-pulse rounded" />
			</Panel>
		);
	}
	if (!job) {
		const last = recent.data?.recent[0];
		return (
			<Panel id="now" title="Now">
				<div className="flex flex-wrap items-center gap-3">
					<Badge variant="secondary">
						<CircleDashedIcon aria-hidden data-icon="inline-start" />
						{status.jobsFailed ? 'Status unavailable' : 'Nothing running'}
					</Badge>
					{last && (
						<p className="text-foreground-muted text-dense">
							The last to finish was {KIND_LABEL[last.kind].toLowerCase()} on {last.subject},{' '}
							<When seconds={last.ended_at} />.
						</p>
					)}
				</div>
			</Panel>
		);
	}
	if (prescreen?.running || tune?.running) {
		const sweep = prescreen?.running
			? prescreen.sweeps?.find((s: { sweep_id: string }) => s.sweep_id === prescreen.active?.sweep_id)
			: tune?.sweeps?.find((s: { sweep_id: string }) => s.sweep_id === tune.running_sweep);
		return (
			<Panel id="now" title={`${job.label}${sweep?.profile ? ` on ${sweep.profile}` : ''}`}>
				<p className="text-foreground-muted text-dense">
					{job.to && (
						<Link to={job.to} className="text-brand underline-offset-4 hover:underline">
							See how far it is
						</Link>
					)}
				</p>
			</Panel>
		);
	}
	if (tests?.active) {
		const p = tests.progress;
		const on = p?.model_entry ?? p?.model;
		return (
			<Panel
				id="now"
				title={`${job.label}${on ? ` on ${on}` : ''}`}
				description={
					p?.tier ? `The ${p.tier} tier, ${p.model_entry ? 'answered as a chat' : 'bare model'}.` : undefined
				}
			>
				{p && p.total > 0 ? (
					<>
						<Progress
							done={p.done}
							total={p.total}
							noun="items graded"
							extra={paceText(tests.started_at, p.done, p.total)}
						/>
						{p.done > 0 && (
							<ul aria-label="Graded so far" className="flex flex-wrap gap-x-4 gap-y-2">
								{Object.entries(p.outcomes)
									.sort(([a, n], [b, m]) => Number(b === 'pass') - Number(a === 'pass') || m - n)
									.map(([outcome, n]) => (
										<li key={outcome} className="inline-flex items-center gap-1.5">
											<OutcomeBadge outcome={outcome} />
											<span className="text-dense tabular-nums">{n}</span>
										</li>
									))}
							</ul>
						)}
					</>
				) : (
					<p className="text-foreground-muted text-dense">
						{tests.job === 'run' ? 'Getting the items ready.' : 'Its page shows how far it is.'}
					</p>
				)}
			</Panel>
		);
	}
	const p = retrieval?.progress;
	return (
		<Panel id="now" title={job.label} description={p?.setup ? `Scoring ${p.setup}.` : undefined}>
			{p && p.total > 0 ? (
				<Progress done={p.done} total={p.total} noun={`done, ${p.stage}`} />
			) : (
				<p className="text-foreground-muted text-dense">Starting.</p>
			)}
		</Panel>
	);
}

/** Who answered, in the words people use for it: the model entry, else the model and its configuration. */
function Setup({ setup, group }: { setup: LeaderSetup; group?: AnswerGroup }) {
	return (
		<>
			{setup.model_entry ?? setup.model}
			{group && <span className="text-foreground-muted text-dense block">{GROUP_LABEL[group]}</span>}
			<span className="text-foreground-muted text-dense block">
				{setup.config_id && <span className="font-mono">{setup.config_id.slice(0, 8)}</span>}
				{setup.effort && setup.effort !== 'provider default' && `${setup.config_id ? ' · ' : ''}${setup.effort} effort`}
			</span>
		</>
	);
}

/**
 * What else tells a benchmark's block apart, when something does: its system
 * prompt and release dates. A chat's prompt is its model entry's own, which
 * the leader's name already says.
 */
const askedWith = (l: Leader): string =>
	[l.group === 'bare' && l.system !== '-' ? `prompt ${l.system.split('@')[0]}` : '', l.item_window ?? '']
		.filter(Boolean)
		.join(', ');

function LeadersPanel() {
	const token = useAuthStore((state) => state.token) ?? '';
	const [params, setParams] = useSearchParams();
	const options = useQuery({
		queryKey: ['test-options'],
		queryFn: () => getTestOptions(token),
		enabled: !!token
	});
	const tiers = orderTiers(options.data?.tiers ?? ['smoke', 'standard', 'full']);
	const asked = params.get('tier');
	const tier = asked && tiers.includes(asked) ? asked : DEFAULT_TIER;
	const query = useQuery({
		queryKey: ['overview', 'leaders', tier],
		queryFn: () => getLeaders(token, tier),
		enabled: !!token
	});
	const rows = query.data?.leaders ?? [];
	return (
		<Panel
			id="leaders"
			title="Leaders"
			description="The best pass rate on each benchmark, with its 95% interval. Local chat, bare and cloud results each have their own leader."
			action={
				<SegmentedControl
					aria-label="Tier"
					value={tier}
					onValueChange={(next) =>
						setParams(
							(prev) => {
								const p = new URLSearchParams(prev);
								p.set('tier', next);
								return p;
							},
							{ replace: true }
						)
					}
					options={tiers.map((value) => ({ value, label: value }))}
				/>
			}
		>
			{query.isPending ? (
				<TableSkeleton label="Loading the leaders" />
			) : query.isError ? (
				<LoadFailed
					what="the leaders"
					error={query.error}
					onRetry={() => query.refetch()}
					retrying={query.isFetching}
				/>
			) : rows.length === 0 ? (
				<p className="text-foreground-muted">
					Nothing has been tested on the {tier} tier yet.{' '}
					<Link to={routePaths.benchmarksTests} className="text-brand underline-offset-4 hover:underline">
						Set up a run
					</Link>
				</p>
			) : (
				<Table aria-label={`Leaders on ${tier}`} stickyFirstColumn className="[--table-surface:var(--surface-1)]">
					<TableHeader>
						<TableRow>
							<TableHead scope="col">Benchmark</TableHead>
							<TableHead scope="col">Leader</TableHead>
							<TableHead scope="col" className="text-right">
								Pass rate, %
							</TableHead>
							<TableHead scope="col">Against the next best</TableHead>
							<TableHead scope="col">Last run</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((l) => (
							<TableRow key={`${l.benchmark}-${l.group}`}>
								<TableCell>
									<Link
										to={`${routePaths.benchmarksCompare}?${new URLSearchParams({ tier })}`}
										className="text-brand font-strong underline-offset-4 hover:underline"
									>
										{l.name}
									</Link>
									{askedWith(l) && <span className="text-foreground-muted text-dense block">{askedWith(l)}</span>}
								</TableCell>
								<TableCell>
									<Setup setup={l.leader} group={l.group} />
								</TableCell>
								<TableCell className="text-right tabular-nums">
									{l.leader.pass_rate === null ? '–' : formatRate(l.leader.pass_rate)}
									<span className="text-foreground-muted text-dense block">
										{formatInterval(l.leader.pass_rate_ci)}
									</span>
									<span className="text-foreground-muted text-dense block">
										{l.leader.n_problems.toLocaleString('en')} items
									</span>
								</TableCell>
								<TableCell>
									{l.next_best ? (
										<div className="flex flex-col items-start gap-1">
											{l.pair && <VerdictBadge pair={l.pair} />}
											<div className="text-dense">
												<Setup setup={l.next_best} />
											</div>
										</div>
									) : (
										<span className="text-foreground-muted text-dense">
											{l.partial ? 'The others answered only part of it' : 'The only one tested'}
										</span>
									)}
								</TableCell>
								<TableCell className="text-dense">
									<When seconds={Date.parse(l.leader.last_run) / 1000} />
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</Panel>
	);
}

function useRecent() {
	const token = useAuthStore((state) => state.token) ?? '';
	return useQuery({ queryKey: ['overview', 'recent'], queryFn: () => getRecent(token), enabled: !!token });
}

const KIND_LABEL: Record<RecentEntry['kind'], string> = {
	tests: 'Tests',
	tune: 'Tune sweep',
	prescreen: 'Pre-screen',
	retrieval: 'Retrieval'
};

/** What an entry came to, in words, and the page that holds it (a retrieval run has none until phase 14). */
export function recentText(r: RecentEntry): { result: string; to?: string } {
	const link = (path: string, key: string) => `${path}?${new URLSearchParams({ [key]: r.id })}`;
	switch (r.kind) {
		case 'tests':
			return {
				result: `${r.tier}, ${GROUP_LABEL[r.group].toLowerCase()}: ${passText(r.passed ?? 0, r.attempted ?? 0)}`,
				to: link(routePaths.benchmarksAnswers, 'run')
			};
		case 'tune':
			return {
				result: `${r.tier}: ${VERDICTS[r.result ?? '']?.label ?? r.result ?? 'Ended'}`,
				to: link(routePaths.benchmarksTune, 'sweep')
			};
		case 'prescreen':
			return {
				result: SWEEP_STATUS[r.result]?.label ?? r.result,
				to: link(routePaths.benchmarksPrescreen, 'sweep')
			};
		case 'retrieval': {
			const setups = `${r.setups} ${r.setups === 1 ? 'setup' : 'setups'}`;
			const outcome =
				r.best_recall_at_5 === null
					? (SWEEP_STATUS[r.result]?.label ?? r.result)
					: `${r.setups === 1 ? '' : 'the best '}found ${formatRate(r.best_recall_at_5)}% in its top 5`;
			return { result: `${setups}: ${outcome}` };
		}
	}
}

function RecentPanel() {
	const query = useRecent();
	const rows = query.data?.recent ?? [];
	return (
		<Panel id="recent" title="Recent" description="Finished runs and searches, newest first.">
			{query.isPending ? (
				<TableSkeleton label="Loading recent runs" />
			) : query.isError ? (
				<LoadFailed
					what="recent runs"
					error={query.error}
					onRetry={() => query.refetch()}
					retrying={query.isFetching}
				/>
			) : rows.length === 0 ? (
				<p className="text-foreground-muted">Nothing has finished yet.</p>
			) : (
				<ul className="-mx-2 flex flex-col">
					{rows.map((r) => {
						const { result, to } = recentText(r);
						const body = (
							<>
								<span className="flex items-baseline justify-between gap-2">
									<span className="font-strong min-w-0 break-words">
										{KIND_LABEL[r.kind]}: {r.subject}
									</span>
									<span className="text-foreground-muted text-caption shrink-0">
										<When seconds={r.ended_at} />
									</span>
								</span>
								<span className="text-foreground-muted text-dense">{result}</span>
							</>
						);
						return (
							<li key={`${r.kind}-${r.id}`}>
								{to ? (
									<Link to={to} className="hover:bg-surface-3 flex flex-col gap-0.5 rounded-lg px-2 py-2">
										{body}
									</Link>
								) : (
									<div className="flex flex-col gap-0.5 px-2 py-2">{body}</div>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</Panel>
	);
}

function When({ seconds }: { seconds: number }) {
	if (!Number.isFinite(seconds)) return <>–</>;
	const t = shownTime(seconds);
	return (
		<time dateTime={t.iso} title={t.exact}>
			{t.label}
		</time>
	);
}
