import { useQuery } from '@tanstack/react-query';
import { PlayIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Disclosure, FormField } from '@/components/settings/formFields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StatusNotice } from '@/components/ui/status-notice';
import {
	checkServe,
	getDatasets,
	getLive,
	getTestOptions,
	type OneItemForm,
	type TestRunForm
} from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { useFieldErrors } from '@/lib/ui/useFieldErrors';
import { type ChatModel, useModels } from '@/routes/chat/useModels';
import { routePaths } from '@/routes/routePaths';
import { blockerOf, defaultEntry, modelEntries, type Serving, targetOf } from './answering';
import { blockingJob } from './BenchmarksLayout';
import { benchmarkName } from './compareFormat';
import { DatasetsPanel } from './DatasetsPanel';
import { RunPanel, StopJob } from './JobProgress';
import { OutcomeBadge } from './OutcomeBadge';
import { Panel } from './serverParts';
import {
	defaultTier,
	missingIncrements,
	orderTiers,
	TIER_SIZE,
	TIME_LIMIT_DEFAULT_MIN,
	timeLimitError,
	windowError
} from './testsFormat';
import { useBenchmarksStatus } from './useBenchmarksStatus';
import { type ItemResult, useTestsJob } from './useTestsJob';

/** A Select cannot hold an empty value, so "none" has a word of its own. */
const NO_SYSTEM = '__none__';

/** The Tests page's old address, which bookmarks and old notes still hold, with whatever they filled in. */
export function ToRunPage() {
	const { search, hash } = useLocation();
	return <Navigate to={{ pathname: routePaths.benchmarksRun, search, hash }} replace />;
}

/**
 * Tests, and one item at a time, both answered as a chat unless the bare model
 * is asked for (docs/plans/benchmarks.md, "Run").
 *
 * What is chosen is in the address (NAV-1): `?as=bare`, `?entry=`, `?tier=`,
 * `?benchmark=` (one or several, separated by commas) and `?system=`. An older
 * link that names a system prompt is a bare run, the only kind there was.
 */
export function RunPage() {
	const token = useAuthStore((state) => state.token) ?? '';
	const [params, setParams] = useSearchParams();
	const job = useTestsJob(token);
	const held = blockingJob(useBenchmarksStatus());

	const optionsQuery = useQuery({
		queryKey: ['test-options'],
		queryFn: () => getTestOptions(token),
		enabled: !!token
	});
	const datasetsQuery = useQuery({
		queryKey: ['test-datasets'],
		queryFn: () => getDatasets(token),
		enabled: !!token
	});
	const serveQuery = useQuery({ queryKey: ['serve-check'], queryFn: () => checkServe(token), enabled: !!token });
	const liveQuery = useQuery({ queryKey: ['live'], queryFn: () => getLive(token), enabled: !!token });
	const { models, loaded: modelsLoaded, failed: modelsFailed } = useModels();

	const setParam = (key: string, value: string | null) =>
		setParams(
			(prev) => {
				const next = new URLSearchParams(prev);
				if (value) next.set(key, value);
				else next.delete(key);
				return next;
			},
			{ replace: true }
		);

	const options = optionsQuery.data;
	const tiers = orderTiers(options?.tiers ?? []);
	const benchmarks: string[] = options?.benchmarks ?? [];
	const systems: string[] = options?.systems ?? [];
	const windowed = options?.windows ?? {};

	const serving: Serving = {
		running: !!serveQuery.data?.running,
		ready: serveQuery.data?.ready !== false,
		profile: serveQuery.data?.profile,
		model: serveQuery.data?.model ?? liveQuery.data?.run?.model,
		recorded: !!liveQuery.data?.run
	};
	const servingKnown = serveQuery.isSuccess && liveQuery.isSuccess;
	/** Answered or failed. A failure holds nothing here: the server still refuses what it cannot run. */
	const servingAsked = !serveQuery.isPending && !liveQuery.isPending;

	const systemParam = params.get('system') ?? '';
	const system = systems.includes(systemParam) ? systemParam : '';
	const bare = params.get('as') === 'bare' || (params.get('as') === null && systemParam !== '');
	const entries = modelEntries(models);
	const entry =
		entries.find((e) => e.id === params.get('entry')) ?? (servingAsked ? defaultEntry(entries, serving) : undefined);
	const cloud = !bare && !!entry && targetOf(entry) === 'cloud';
	const settled = cloud || (servingAsked && (bare || modelsLoaded || modelsFailed));
	// What is served matters to every answer but a cloud one, and a chat needs an entry whatever is served.
	const blocker = settled && (servingKnown || (!bare && !entry?.local)) ? blockerOf(bare, entry, serving) : null;
	/** What answers, as both forms send it: the server never guesses where the items go. */
	const answering = bare
		? { target: 'local' as const, ...(system ? { system } : {}) }
		: { target: cloud ? ('cloud' as const) : ('local' as const), harness_model: entry?.id };
	const off = job.busy || !!held || !settled || !!blocker;

	const entryName = (id: string) => models.find((m) => m.id === id)?.name ?? id;
	const showRun =
		job.log.job === 'run' && (job.running || !!job.log.done || !!job.log.error || job.log.items.length > 0);
	const testing = job.log.job === 'run' && job.running;

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<div>
				<h2 className="text-heading font-title tracking-tight">Run</h2>
				<p className="text-foreground-muted text-dense">
					Give a model the test items, as a chat would or bare, and grade its answers.
				</p>
			</div>
			{showRun && <RunPanel job={job} entryName={entryName} />}
			{/* Hidden, not removed: what was filled in, such as a slice, must still be there for the next run. */}
			<div hidden={testing} className={testing ? undefined : 'flex min-w-0 flex-col gap-6'}>
				<Panel id="answering" title="What answers" description="Used by both the tests and a single item below.">
					<AnswerAs
						bare={bare}
						onBare={(next) => {
							setParams(
								(prev) => {
									const now = new URLSearchParams(prev);
									now.delete('system');
									if (next) now.set('as', 'bare');
									else now.delete('as');
									return now;
								},
								{ replace: true }
							);
						}}
						entries={entries}
						entry={entry}
						onEntry={(id) => setParam('entry', id)}
						entriesFailed={modelsFailed}
						served={serving.running || serving.recorded ? (serving.profile ?? serving.model ?? 'A model') : null}
						systems={systems}
						system={system}
						onSystem={(name) =>
							setParams(
								(prev) => {
									const now = new URLSearchParams(prev);
									now.set('as', 'bare');
									if (name) now.set('system', name);
									else now.delete('system');
									return now;
								},
								{ replace: true }
							)
						}
					/>
					{(serveQuery.isError || liveQuery.isError) && (
						<p role="alert" className="text-danger text-dense">
							Couldn't tell what is being served: {String(serveQuery.error ?? liveQuery.error)}
						</p>
					)}
					<div id="run-held" className="contents">
						{held ? (
							<StatusNotice
								tone="pending"
								title="Another job is using the machine"
								action={
									<Button asChild size="sm" variant="outline">
										<Link to={held.to ?? routePaths.benchmarks}>Open it</Link>
									</Button>
								}
							>
								<p>{held.label}. Tests can start when it ends.</p>
							</StatusNotice>
						) : (
							blocker && (
								<StatusNotice
									tone="warning"
									title={blocker.title}
									action={
										entry || bare ? (
											<Button asChild size="sm" variant="outline">
												<Link
													to={
														blocker.profile
															? `${routePaths.server}?profile=${encodeURIComponent(blocker.profile)}`
															: routePaths.server
													}
												>
													Open Server
												</Link>
											</Button>
										) : undefined
									}
								>
									<p>{blocker.why}</p>
								</StatusNotice>
							)
						)}
					</div>
				</Panel>
				{optionsQuery.isError ? (
					<p role="alert" className="text-danger text-dense">
						Couldn't load the tiers and benchmarks: {String(optionsQuery.error)}
					</p>
				) : !options ? (
					<p className="text-foreground-muted text-dense">Loading…</p>
				) : (
					<Forms
						job={job}
						off={off}
						tiers={tiers}
						benchmarks={benchmarks}
						windowed={windowed}
						tierParam={params.get('tier') ?? ''}
						onTier={(tier) => setParam('tier', tier)}
						benchmarkParam={params.get('benchmark')}
						onBenchmarks={(names) => setParam('benchmark', names)}
						answering={answering}
						paidEntry={cloud ? entry : undefined}
					/>
				)}
			</div>
			<DatasetsPanel datasets={datasetsQuery.data ?? []} windowed={windowed} job={job} held={!!held} />
		</div>
	);
}

/** Chat or bare model, and the model entry a chat goes through. Where it runs follows from the entry. */
function AnswerAs({
	bare,
	onBare,
	entries,
	entry,
	onEntry,
	entriesFailed,
	served,
	systems,
	system,
	onSystem
}: {
	bare: boolean;
	onBare: (bare: boolean) => void;
	entries: ChatModel[];
	entry: ChatModel | undefined;
	onEntry: (id: string) => void;
	entriesFailed: boolean;
	served: string | null;
	systems: string[];
	system: string;
	onSystem: (name: string) => void;
}) {
	return (
		<div className="flex max-w-[40rem] flex-col gap-4">
			<div className="flex flex-col items-start gap-2">
				<Label id="answer-as">Answer as</Label>
				<SegmentedControl
					aria-labelledby="answer-as"
					aria-describedby="answer-as-help"
					value={bare ? 'bare' : 'chat'}
					onValueChange={(v) => onBare(v === 'bare')}
					options={[
						{ value: 'chat', label: 'Chat' },
						{ value: 'bare', label: 'Bare model' }
					]}
				/>
				<p id="answer-as-help" className="text-foreground-muted text-dense">
					{bare
						? 'Each item goes straight to the served model, with no tools. This measures the model alone.'
						: 'Each item is a temporary chat, with the prompt and tools a real chat has. Web search is off.'}
				</p>
			</div>
			{bare ? (
				<div className="grid gap-4 sm:grid-cols-2">
					<Shown label="Model">{served ? `${served}, the served model` : 'None served'}</Shown>
					<Pick
						id="tests-system"
						label="System prompt"
						value={system || NO_SYSTEM}
						onChange={(v) => onSystem(v === NO_SYSTEM ? '' : v)}
						options={[{ value: NO_SYSTEM, label: 'No system prompt' }, ...systems.map((s) => ({ value: s, label: s }))]}
					/>
				</div>
			) : entriesFailed ? (
				<p role="alert" className="text-danger text-dense">
					Couldn't load the model entries. Reload the page to try again.
				</p>
			) : (
				<div className="grid gap-4 sm:grid-cols-2">
					<Pick
						id="run-entry"
						label="Model entry"
						value={entry?.id ?? ''}
						onChange={onEntry}
						placeholder={entries.length ? 'Choose an entry' : 'No entries'}
						options={entries.map((e) => ({
							value: e.id,
							label: `${e.name} · ${targetOf(e) === 'cloud' ? 'Cloud' : 'Local'}`
						}))}
						help="From Workspace > Models."
					/>
					{entry && (
						<Shown
							label="Runs on"
							help={
								targetOf(entry) === 'cloud'
									? "Paid. The items go to the entry's provider, with its prompt, tools and your skills. Results stay apart from local ones."
									: undefined
							}
						>
							<Badge variant="secondary">{targetOf(entry) === 'cloud' ? 'Cloud' : 'This machine'}</Badge>
							<span className="font-mono text-dense break-all">
								{entry.local?.profile ?? entry.info?.base_model_id}
							</span>
						</Shown>
					)}
				</div>
			)}
		</div>
	);
}

/** A fact beside the fields, laid out as one of them. */
function Shown({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<p className="text-body font-strong">{label}</p>
			<div className="flex min-h-9 flex-wrap items-center gap-2">{children}</div>
			{help && <p className="text-foreground-muted text-dense">{help}</p>}
		</div>
	);
}

function Pick({
	id,
	label,
	value,
	onChange,
	options,
	help,
	placeholder
}: {
	id: string;
	label: string;
	value: string;
	onChange: (value: string) => void;
	options: { value: string; label: string }[];
	help?: string;
	placeholder?: string;
}) {
	return (
		<FormField id={id} label={label} help={help}>
			{(props) => (
				<Select value={value} onValueChange={onChange}>
					<SelectTrigger {...props} className="w-full">
						<SelectValue placeholder={placeholder} />
					</SelectTrigger>
					<SelectContent>
						{options.map((o) => (
							<SelectItem key={o.value} value={o.value}>
								{o.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			)}
		</FormField>
	);
}

type Windowed = NonNullable<Awaited<ReturnType<typeof getTestOptions>>['windows']>;

/** The tests and the single item, which share the time limit and what answers. */
function Forms({
	job,
	off,
	tiers,
	benchmarks,
	windowed,
	tierParam,
	onTier,
	benchmarkParam,
	onBenchmarks,
	answering,
	paidEntry
}: {
	job: ReturnType<typeof useTestsJob>;
	/** Nothing can start now; the notice under What answers says why. */
	off: boolean;
	tiers: string[];
	benchmarks: string[];
	windowed: Windowed;
	tierParam: string;
	onTier: (tier: string) => void;
	benchmarkParam: string | null;
	onBenchmarks: (names: string | null) => void;
	answering: Pick<TestRunForm, 'target' | 'harness_model' | 'system'>;
	/** The entry, when its answers are paid for. */
	paidEntry: ChatModel | undefined;
}) {
	const suite = tiers.includes(tierParam) ? tierParam : defaultTier(tiers);
	// A windowed benchmark needs a date to draw from, so it is only in a run that asks for it.
	const usual = benchmarks.filter((b) => !windowed[b]);
	const named = benchmarkParam?.split(',').filter((b) => benchmarks.includes(b));
	const [none, setNone] = useState(false);
	const picked = none ? [] : named?.length ? named : usual;
	const pick = (next: string[]) => {
		const ordered = benchmarks.filter((b) => next.includes(b));
		setNone(ordered.length === 0);
		onBenchmarks(!ordered.length || ordered.join() === usual.join() ? null : ordered.join());
	};

	const [slice, setSlice] = useState('');
	const [resume, setResume] = useState(false);
	const [timeLimit, setTimeLimit] = useState(TIME_LIMIT_DEFAULT_MIN);
	const [windowMin, setWindowMin] = useState('');
	const [windowMax, setWindowMax] = useState('');
	const [itemBenchmark, setItemBenchmark] = useState('');
	const [itemId, setItemId] = useState('');
	const [confirming, setConfirming] = useState(false);
	const [advanced, setAdvanced] = useState<boolean | null>(null);
	const {
		errors: fieldErrors,
		field: fieldEvents,
		submit: submitFields
	} = useFieldErrors({ timeLimit: timeLimitError(timeLimit) || undefined }, ['timeLimit'] as const);
	const timeLimitS = Number(timeLimit.trim()) * 60;

	const inWindow = picked.filter((b) => windowed[b]);
	const missing = inWindow.flatMap((b) => missingIncrements(windowed[b].increments, windowMin, windowMax));
	const windowProblem = !inWindow.length
		? ''
		: !windowMin
			? `${inWindow.map(benchmarkName).join(', ')} needs a first date.`
			: windowError(windowMin, windowMax) ||
				(missing.length ? `These dates need ${missing.join(', ')}: fetch it under Datasets first.` : '');
	const unfetched = Object.keys(windowed).filter((b) => !windowed[b].date_range);

	const run = () => {
		const form: TestRunForm = { suite, benchmarks: picked, time_limit_s: timeLimitS, ...answering };
		if (slice.trim()) form.slice = slice.trim();
		if (resume) form.resume = true;
		if (inWindow.length) {
			form.window_min = windowMin;
			if (windowMax) form.window_max = windowMax;
		}
		job.start({ job: 'run', form });
	};
	const runItem = () => {
		const form: OneItemForm = {
			benchmark: itemBenchmark || benchmarks[0],
			item_id: itemId.trim(),
			time_limit_s: timeLimitS,
			...answering
		};
		job.start({ job: 'item', form });
	};
	const itemJob = job.log.job === 'item';

	return (
		<>
			<Panel
				id="tests"
				title="Tests"
				description="Grades every item the tier draws and adds the answers to the results."
				action={
					<Button
						onClick={() => {
							if (!submitFields()) return;
							if (paidEntry) setConfirming(true);
							else run();
						}}
						disabled={off || !suite || !picked.length || !!windowProblem}
						aria-describedby={off ? 'run-held' : undefined}
					>
						<PlayIcon aria-hidden data-icon="inline-start" />
						{job.starting && job.log.job === 'run' ? 'Starting…' : `Run ${suite}`}
					</Button>
				}
			>
				{/* FBK-1: a failure to start shows in the panel of the button that was pressed. */}
				{job.refused?.job === 'run' && (
					<p role="alert" className="text-danger text-dense">
						Couldn't start the run: {job.refused.error}
					</p>
				)}
				<div className="grid max-w-[40rem] gap-4 sm:grid-cols-2">
					<Pick
						id="tests-tier"
						label="Tier"
						value={suite}
						onChange={onTier}
						options={tiers.map((t) => ({ value: t, label: TIER_SIZE[t] ? `${t} · ${TIER_SIZE[t]}` : t }))}
					/>
					<FormField
						id="tests-time-limit"
						label="Time limit per item (minutes)"
						error={fieldErrors.timeLimit}
						help="An answer still coming after this is recorded as out of time."
					>
						{(props) => (
							<Input
								{...props}
								{...fieldEvents('timeLimit')}
								inputMode="numeric"
								autoComplete="off"
								value={timeLimit}
								onChange={(e) => setTimeLimit(e.target.value)}
							/>
						)}
					</FormField>
				</div>
				<fieldset className="flex flex-col" aria-describedby="tests-benchmarks-help">
					<legend className="text-body font-strong mb-1">Benchmarks</legend>
					<div className="flex flex-wrap gap-x-6">
						{benchmarks.map((b) => (
							<div key={b} className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
								<Checkbox
									id={`tests-benchmark-${b}`}
									checked={picked.includes(b)}
									disabled={unfetched.includes(b)}
									onCheckedChange={(on) => {
										pick(on === true ? [...picked, b] : picked.filter((x) => x !== b));
										if (on === true && windowed[b]) setAdvanced(true);
									}}
								/>
								<Label htmlFor={`tests-benchmark-${b}`} className="font-normal">
									{benchmarkName(b)}
								</Label>
							</div>
						))}
					</div>
					<p
						id="tests-benchmarks-help"
						className={`${picked.length ? 'text-foreground-muted' : 'text-danger'} text-dense mt-1`}
					>
						{!picked.length
							? 'Choose at least one benchmark.'
							: unfetched.length
								? `${unfetched.map(benchmarkName).join(', ')} must be fetched first, under Datasets.`
								: Object.keys(windowed).length
									? `${Object.keys(windowed).map(benchmarkName).join(', ')} also needs dates, under Advanced.`
									: ''}
					</p>
				</fieldset>
				{windowProblem && <p className="text-warning text-dense">{windowProblem}</p>}
				<Disclosure
					title="Advanced"
					description="A slice of the items, release dates, and resuming."
					open={advanced ?? inWindow.length > 0}
					onOpenChange={setAdvanced}
				>
					<div className="grid max-w-[40rem] gap-4 sm:grid-cols-2">
						<FormField id="tests-slice" label="Slice" optional help="For example 0:50, the first 50 items.">
							{(props) => <Input {...props} value={slice} onChange={(e) => setSlice(e.target.value)} />}
						</FormField>
						<div className="hidden sm:block" />
						{inWindow.length > 0 && (
							<>
								<FormField
									id="tests-window-min"
									label="Window from"
									help={inWindow
										.map((b) => windowed[b].date_range)
										.filter((range) => range !== null)
										.map((range) => `Fetched problems: ${range[0]} to ${range[1]}.`)
										.join(' ')}
								>
									{(props) => (
										<Input {...props} type="date" value={windowMin} onChange={(e) => setWindowMin(e.target.value)} />
									)}
								</FormField>
								<FormField id="tests-window-max" label="Window to" optional>
									{(props) => (
										<Input {...props} type="date" value={windowMax} onChange={(e) => setWindowMax(e.target.value)} />
									)}
								</FormField>
							</>
						)}
						<div className="flex items-center gap-2 sm:col-span-2">
							<Checkbox id="tests-resume" checked={resume} onCheckedChange={(on) => setResume(on === true)} />
							<Label htmlFor="tests-resume" className="font-normal">
								Resume the previous run
							</Label>
						</div>
					</div>
				</Disclosure>
			</Panel>
			<Panel
				id="one-item"
				title="One item"
				description={`Ask one item and read the answer. It is not added to the results.${paidEntry ? ' The answer is paid for.' : ''}`}
				action={
					<>
						{itemJob && job.running && <StopJob job={job} label="Stop" />}
						<Button
							variant="outline"
							disabled={off || !itemId.trim() || !benchmarks.length}
							aria-describedby={off ? 'run-held' : undefined}
							onClick={() => submitFields() && runItem()}
						>
							{itemJob && job.busy ? 'Answering…' : 'Run item'}
						</Button>
					</>
				}
			>
				<div className="grid max-w-[40rem] gap-4 sm:grid-cols-2">
					<Pick
						id="tests-item-benchmark"
						label="Item benchmark"
						value={itemBenchmark || benchmarks[0] || ''}
						onChange={setItemBenchmark}
						options={benchmarks.map((b) => ({ value: b, label: benchmarkName(b) }))}
					/>
					<FormField id="tests-item-id" label="Item id" help="For example HumanEval/0.">
						{(props) => <Input {...props} value={itemId} onChange={(e) => setItemId(e.target.value)} />}
					</FormField>
				</div>
				{job.refused?.job === 'item' && (
					<p role="alert" className="text-danger text-dense">
						Couldn't run the item: {job.refused.error}
					</p>
				)}
				{itemJob && job.log.error && (
					<p role="alert" className="text-danger text-dense">
						{job.log.error}
					</p>
				)}
				{itemJob && job.log.done?.cancelled && !job.log.result && (
					<p className="text-foreground-muted text-dense">Stopped before it was graded.</p>
				)}
				{itemJob && job.log.result && <ItemAnswer result={job.log.result} />}
			</Panel>
			<ConfirmDialog
				open={confirming}
				onOpenChange={setConfirming}
				title={`Run ${suite} on ${paidEntry?.name ?? 'a cloud model'}?`}
				confirmLabel="Start paid run"
				onConfirm={() => {
					setConfirming(false);
					run();
				}}
			>
				This sends{' '}
				{slice.trim()
					? `items ${slice.trim()} of the tier`
					: suite === 'full'
						? 'every item'
						: (TIER_SIZE[suite] ?? 'every item of the tier')}{' '}
				from {picked.length} {picked.length === 1 ? 'benchmark' : 'benchmarks'} to the entry's provider, which charges
				for every answer. An item that uses tools is charged for several requests.
			</ConfirmDialog>
		</>
	);
}

function ItemAnswer({ result }: { result: ItemResult }) {
	return (
		<div className="text-dense flex max-w-[56rem] flex-col gap-2 rounded-panel border p-3" data-testid="item-result">
			<div className="flex flex-wrap items-center gap-2">
				<span className="font-strong">
					{result.benchmark}/{result.item_id}
				</span>
				<OutcomeBadge outcome={result.outcome} />
				{result.reason && <span className="text-foreground-muted">{result.reason}</span>}
				{result.wall_ms !== undefined && (
					<span className="text-foreground-muted ml-auto tabular-nums">{(result.wall_ms / 1000).toFixed(1)} s</span>
				)}
			</div>
			{result.excluded && <p className="text-warning">A suite here leaves this item out: {result.excluded}</p>}
			{result.content && (
				<pre className="bg-surface-2 max-h-72 overflow-auto rounded p-2 whitespace-pre-wrap">{result.content}</pre>
			)}
		</div>
	);
}
