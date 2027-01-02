import { ActivityIcon, CircleDashedIcon } from 'lucide-react';
import { Link, matchPath, Outlet, useLocation } from 'react-router';
import { SectionSkeleton, SectionTabs } from '@/components/layout/SectionTabs';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page-header';
import type { RetrievalStatus, TestsStatus } from '@/lib/apis/benchmarks';
import { routePaths } from '@/routes/routePaths';
import { useBenchmarksGate } from './useBenchmarksGate';
import { type BenchmarksStatus, useBenchmarksStatus } from './useBenchmarksStatus';

/**
 * NAV-2: the section's tabs, in the order of the approved layout
 * (docs/plans/benchmarks.md). Tune and Results each still hold several
 * pages, listed in a second strip, until phases 12 and 13 build each as one
 * page. Serving is not here: it has the Server page, beside Benchmarks. Retrieval gets its tab with its page (phase 14).
 */
const TABS: { to: string; label: string; group: string; pages?: { to: string; label: string }[] }[] = [
	{ to: routePaths.benchmarks, label: 'Overview', group: 'Now' },
	{ to: routePaths.benchmarksTests, label: 'Run', group: 'Measure' },
	{
		to: routePaths.benchmarksPrescreen,
		label: 'Tune',
		group: 'Measure',
		pages: [
			{ to: routePaths.benchmarksPrescreen, label: 'Pre-screen' },
			{ to: routePaths.benchmarksTune, label: 'Tune sweep' }
		]
	},
	{
		to: routePaths.benchmarksCompare,
		label: 'Results',
		group: 'Read',
		pages: [
			{ to: routePaths.benchmarksCompare, label: 'Compare' },
			{ to: routePaths.benchmarksAnswers, label: 'Answers' },
			{ to: routePaths.benchmarksReport, label: 'Report' }
		]
	}
];

/**
 * The Benchmarks section: the gate (admin + features.enable_benchmarks, see
 * useBenchmarksGate.ts), its tabs with a chip naming the running job, and one
 * line above every page saying what is served (#1254).
 */
export function BenchmarksLayout() {
	const gate = useBenchmarksGate();
	if (gate !== 'allowed') return <SectionSkeleton label="benchmarks" />;
	return <Section />;
}

function Section() {
	const { pathname } = useLocation();
	const status = useBenchmarksStatus();
	const open = TABS.find((tab) => (tab.pages ?? [tab]).some((page) => matchPath(page.to, pathname)));
	return (
		<div className="flex h-full flex-col">
			<div className="flex flex-col gap-3 border-b px-4 pt-4">
				<div className="ps-[var(--shell-menu-inset,0px)]">
					<PageHeader
						title="Benchmarks"
						description="Measure models on this machine and in the cloud, and compare them."
					/>
				</div>
				{/* On a narrow screen the chip goes above the strip, at its right, rather than squeezing it. */}
				<div className="flex flex-wrap-reverse items-center justify-end gap-x-4 gap-y-1">
					<SectionTabs
						label="Benchmarks"
						tabs={TABS.map((tab) => ({ to: tab.to, label: tab.label, group: tab.group, active: tab === open }))}
						className="min-w-0 flex-[1_1_20rem]"
					/>
					{status.jobsPending ? (
						<span aria-hidden className="bg-surface-3 mb-1 h-6 w-32 shrink-0 animate-pulse rounded-4xl" />
					) : (
						<StatusChip state={chipState(status)} unavailable={status.jobsFailed} />
					)}
				</div>
			</div>
			<div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
				<div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
					{open?.pages && <SectionTabs label={`${open.label} pages`} tabs={open.pages} className="min-w-0" />}
					<ServedLine status={status} />
				</div>
				<div className="min-h-0 min-w-0 flex-1">
					<Outlet />
				</div>
			</div>
		</div>
	);
}

/** What is served, in one line with a link to where it is started and stopped. */
function ServedLine({ status }: { status: BenchmarksStatus }) {
	if (status.servingPending) {
		return <span aria-hidden className="bg-surface-3 block h-5 w-56 animate-pulse rounded" />;
	}
	const served = servedState(status);
	return (
		<p className="text-foreground-muted text-dense">
			{served ? (
				<>
					{served.verb} <span className="text-foreground font-strong">{served.name}</span>
					{served.detail && (
						<>
							{' · '}
							<span className="font-mono">{served.detail}</span>
						</>
					)}
					.{' '}
				</>
			) : status.servingFailed ? (
				"Can't tell what is served. "
			) : (
				'No local model is served. '
			)}
			<Link
				to={routePaths.server}
				className="text-brand inline-flex min-h-6 items-center underline-offset-4 hover:underline pointer-coarse:min-h-11"
			>
				{served || status.servingFailed ? 'Open Server' : 'Serve one'}
			</Link>
		</p>
	);
}

/** What the line above the pages says is served: the running model, else a run still being recorded, else null. */
export function servedState({
	check,
	live
}: {
	check?: { running?: boolean; profile?: string | null } | null;
	live?: { run?: { config_id?: string | null; model?: string | null } | null } | null;
}): { verb: 'Serving' | 'Recording'; name: string; detail?: string } | null {
	const detail = live?.run?.config_id ? live.run.config_id.slice(0, 8) : undefined;
	if (check?.running) return { verb: 'Serving', name: check.profile ?? 'a model', detail };
	if (live?.run) return { verb: 'Recording', name: live.run.model ?? 'a run', detail };
	return null;
}

/** `to` is missing for a job that has no page yet. */
export type ChipState = { label: string; detail?: string; to?: string };

/** The chip (NAV-2): a success link to the running job, or a secondary word when nothing runs. */
export function StatusChip({ state, unavailable = false }: { state: ChipState | null; unavailable?: boolean }) {
	return (
		<div role="status" className="flex shrink-0 items-center pb-1">
			{state?.to ? (
				<Link to={state.to} className="inline-flex min-h-6 items-center rounded-4xl pointer-coarse:min-h-11">
					<RunningBadge state={state} />
				</Link>
			) : state ? (
				<RunningBadge state={state} />
			) : (
				<Badge variant="secondary" className="text-dense h-6 px-2.5">
					<CircleDashedIcon aria-hidden data-icon="inline-start" />
					{unavailable ? 'Status unavailable' : 'Nothing running'}
				</Badge>
			)}
		</div>
	);
}

function RunningBadge({ state }: { state: ChipState }) {
	return (
		<Badge variant="success" className="text-dense h-6 px-2.5">
			<ActivityIcon aria-hidden data-icon="inline-start" />
			{state.label}
			{state.detail && (
				<>
					{' · '}
					{/* The count moves every poll; only a job starting or ending is worth announcing. */}
					<span aria-live="off" className="tabular-nums">
						{state.detail}
					</span>
				</>
			)}
		</Badge>
	);
}

/** What the chip calls each kind of Tests job. */
const TESTS_JOB_LABEL: Record<NonNullable<TestsStatus['job']>, string> = {
	run: 'Tests running',
	fetch: 'Fetching datasets',
	selfcheck: 'Selfcheck running',
	item: 'Testing one item'
};

const count = (p?: { done: number; total: number } | null) =>
	p && p.total > 0 ? `${p.done.toLocaleString('en')} of ${p.total.toLocaleString('en')}` : undefined;

/** The running job in words, how far it is and its page; null when none runs. Only one job runs at a time. */
export function chipState({
	tune,
	prescreen,
	tests,
	retrieval
}: {
	tune?: { running?: boolean; running_sweep?: string | null } | null;
	prescreen?: { running?: boolean; active?: { sweep_id?: string } | null } | null;
	tests?: Pick<TestsStatus, 'active' | 'job' | 'progress'> | null;
	retrieval?: Pick<RetrievalStatus, 'active' | 'job' | 'progress'> | null;
}): ChipState | null {
	const sweepLink = (path: string, id?: string) => (id ? `${path}?${new URLSearchParams({ sweep: id })}` : path);
	if (prescreen?.running) {
		return { label: 'Pre-screen running', to: sweepLink(routePaths.benchmarksPrescreen, prescreen.active?.sweep_id) };
	}
	// The rows cannot say which sweep runs: one a dead backend left open reads
	// 'running', and a resumed one reads as its last stop left it.
	if (tune?.running) {
		return { label: 'Tune sweep running', to: sweepLink(routePaths.benchmarksTune, tune.running_sweep ?? undefined) };
	}
	if (tests?.active && tests.job) {
		return { label: TESTS_JOB_LABEL[tests.job], detail: count(tests.progress), to: routePaths.benchmarksTests };
	}
	// Its page comes with phase 14; until then the API alone starts one.
	if (retrieval?.active) {
		return {
			label: retrieval.job === 'fetch' ? 'Fetching a retrieval dataset' : 'Retrieval running',
			detail: count(retrieval.progress)
		};
	}
	return null;
}

/** The job a model cannot be served beside: a search or a retrieval run, which the server refuses a start during. */
export function blockingJob(status: Omit<Parameters<typeof chipState>[0], 'tests'>): ChipState | null {
	return chipState({ tune: status.tune, prescreen: status.prescreen, retrieval: status.retrieval });
}
