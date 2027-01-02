import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ActivityIcon, CircleAlertIcon, LoaderCircleIcon, PlayIcon, RefreshCwIcon, SquareIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { LoadFailed } from '@/components/common/LoadFailed';
import { Spinner } from '@/components/common/Spinner';
import { Disclosure, FormField } from '@/components/settings/formFields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusNotice } from '@/components/ui/status-notice';
import {
	checkServe,
	getLive,
	getServeProfile,
	parseBenchmarksEventStream,
	previewServe,
	type ServeStartForm,
	startServe,
	stopServe,
	streamServe
} from '@/lib/apis/benchmarks';
import { listProfiles, type ProfileEntry } from '@/lib/apis/benchmarks/profiles';
import { errorMessage } from '@/lib/apis/errors';
import { useAuthStore } from '@/lib/stores/authStore';
import { useFieldErrors } from '@/lib/ui/useFieldErrors';
import { routePaths } from '@/routes/routePaths';
import { blockingJob } from './BenchmarksLayout';
import { ChoiceSelect, FlagLabel } from './fields';
import { ProfilesPanel } from './ProfilesPanel';
import { argvToText, type DefinitionKey, FIELD_META, isEditParam, showValue } from './profileForm';
import { speculativeOnly } from './resultLinks';
import { type LogLine, ServeLog } from './ServeLog';
import { SwitchProfileDialog } from './SwitchProfileDialog';
import { CopyText, Fact, Facts, Panel } from './serverParts';
import { useBenchmarksStatus } from './useBenchmarksStatus';

const CHECK_POLL_MS = 5000;
const LOADING_POLL_MS = 1500;
const PREVIEW_DEBOUNCE_MS = 300;

/** The number overrides, in page order; each is kept in the address under its own name (NAV-1). */
const NUMBER_FIELDS = ['ngl', 'ctx', 'threads', 'parallel'] as const;
type NumberField = (typeof NUMBER_FIELDS)[number];

/** A number override's words (WRD-2), its flag, the profile field it overrides, and its least value. */
const NUMBER_META: Record<NumberField, { label: string; flag: string; key: DefinitionKey; min: number; unit: string }> =
	{
		ngl: { label: 'GPU layers', flag: '-ngl', key: 'ngl', min: 0, unit: 'layers' },
		ctx: { label: 'Context', flag: '-c', key: 'ctx', min: 1, unit: 'tokens' },
		threads: { label: 'Threads', flag: '-t', key: 'threads', min: 1, unit: 'threads' },
		parallel: { label: 'Parallel slots', flag: '--parallel', key: 'parallel', min: 1, unit: 'slots' }
	};

/** What is wrong with a number override, or nothing (FRM-2: what is wrong and how to put it right). */
export function overrideProblem(field: NumberField, raw: string): string | undefined {
	const value = raw.trim();
	if (!value) return undefined;
	const { min, unit } = NUMBER_META[field];
	if (!/^\d+$/.test(value) || Number(value) < min) return `Enter a whole number of ${unit}, ${min} or more.`;
	return undefined;
}

/** How long a server has been up, in words with units (WRD-5): "1 h 06 min", "4 min", "35 s". */
export function uptime(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	if (s < 60) return `${s} s`;
	const minutes = Math.floor(s / 60);
	if (minutes < 60) return `${minutes} min`;
	return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

function useDebounced<T>(value: T, ms: number): T {
	const [debounced, setDebounced] = useState(value);
	useEffect(() => {
		const timer = setTimeout(() => setDebounced(value), ms);
		return () => clearTimeout(timer);
	}, [value, ms]);
	return debounced;
}

/** A profile in the picker: its name, "(default)", and its display name (#976). */
const profileLabel = (entry: ProfileEntry) =>
	`${entry.profile.name}${entry.profile.is_default ? ' (default)' : ''} · ${entry.profile.display_name}`;

/**
 * The chat model on the Server page (docs/plans/benchmarks.md, "The approved
 * layout"). Started as a port of d863707:apps/openwebui/src/lib/components/
 * benchmarks/Serve.svelte.
 *
 * With nothing served: the profile, this start's overrides and the command it
 * would run (GET /serve/preview, B-D5), the last two folded. What stops a
 * start stands outside the folds: a missing weights file, a refusal, a job
 * that has the machine, or a last server that ended on its own, with its log.
 *
 * With one served: its state, settings and what uses it, read from the server
 * itself (/serve/check's `served`), because the profile may have a newer
 * version by now. Stop asks first when it would end a test run; the switch
 * dialog always says what it ends.
 *
 * The profile and overrides live in the address (`?profile=&ngl=&ctx=&threads=
 * &parallel=&ot=&reasoning=&spec=`, NAV-1): a link prefills the form and
 * never starts anything. `?edit=<profile>&def.<field>=` opens Manage
 * profiles on a prefilled new version (B-D8; ProfilesPanel).
 */
export function ChatModelPanel() {
	const token = useAuthStore((state) => state.token) ?? '';
	const queryClient = useQueryClient();
	const [params, setParams] = useSearchParams();

	// The form starts from the address once; after that the address follows the form.
	const [selectedProfile, setSelectedProfile] = useState(() => params.get('profile') ?? '');
	const [numbers, setNumbers] = useState<Record<NumberField, string>>(() => ({
		ngl: params.get('ngl') ?? '',
		ctx: params.get('ctx') ?? '',
		threads: params.get('threads') ?? '',
		parallel: params.get('parallel') ?? ''
	}));
	const [ot, setOt] = useState(() => params.get('ot') ?? '');
	const [reasoning, setReasoning] = useState(() => params.get('reasoning') ?? '');
	// '' keeps the profile's flags, 'off' drops them, anything else (a Tune
	// winner's link) replaces them: the three states Start takes (llama-cpp.md).
	// A link's flags are taken only when they are all speculative options
	// (the server refuses the rest with a 422): `spec=--host 0.0.0.0` is
	// named in a notice and never becomes an option, let alone the chosen one.
	const [linkSpec] = useState(() => (params.get('spec') ?? '').trim());
	const [refusedLinkSpec] = useState(() => (speculativeOnly(linkSpec) ? '' : linkSpec));
	const [spec, setSpec] = useState(() => (refusedLinkSpec ? '' : linkSpec));
	const [specFromLink] = useState(() => (linkSpec === 'off' || refusedLinkSpec ? '' : linkSpec));
	// The profile a link's flags were chosen for: another model may have no use for them (MTP needs its head).
	const [linkProfile, setLinkProfile] = useState(() => params.get('profile') ?? '');
	const [actionError, setActionError] = useState<{ title: string; reason: string } | null>(null);
	const switchButton = useRef<HTMLButtonElement>(null);
	const [switchOpen, setSwitchOpen] = useState(false);
	const [asking, setAsking] = useState(false);
	const stopButton = useRef<HTMLButtonElement>(null);
	const serveButton = useRef<HTMLButtonElement>(null);
	// Whether Serve or Stop was pressed here, which is when losing the focus with the button matters.
	const pressed = useRef(false);
	const blockedBy = blockingJob(useBenchmarksStatus());
	const [profilesPanelOpen, setProfilesPanelOpen] = useState(() => params.has('edit'));

	const profilesQuery = useQuery({
		queryKey: ['profiles', 'active'],
		queryFn: () => listProfiles(token, false),
		enabled: !!token
	});
	const entries = profilesQuery.data ?? [];

	const checkQuery = useQuery({
		queryKey: ['serve-check'],
		queryFn: () => checkServe(token),
		enabled: !!token,
		// Sooner while it loads, so Ready follows the server closely.
		refetchInterval: (query) => (query.state.data?.running && !query.state.data.ready ? LOADING_POLL_MS : CHECK_POLL_MS)
	});
	const running = checkQuery.data?.running === true;
	const ready = running && checkQuery.data?.ready === true;
	const served = checkQuery.data?.served ?? null;
	const ended = checkQuery.data?.ended ?? null;

	// #976: the picker opens on what is served, else the default profile, unless the address named one.
	const seeded = useRef(!!selectedProfile);
	useEffect(() => {
		if (seeded.current || !checkQuery.data || !profilesQuery.data) return;
		seeded.current = true;
		const list = profilesQuery.data;
		const fromCheck = checkQuery.data.profile;
		const fallback = list.find((e) => e.profile.is_default)?.profile.name ?? list[0]?.profile.name;
		const name = fromCheck && list.some((e) => e.profile.name === fromCheck) ? fromCheck : fallback;
		if (name) setSelectedProfile(name);
		// A link with flags and no profile meant whichever profile it opens on.
		if (name) setLinkProfile((was) => was || name);
	}, [checkQuery.data, profilesQuery.data]);

	const servedProfile = running ? (checkQuery.data?.profile ?? selectedProfile) : '';
	const definition = entries.find((e) => e.profile.name === selectedProfile)?.version;
	// A link can name a profile that was archived or never was.
	const unknownProfile = profilesQuery.isSuccess && !!selectedProfile && !definition;

	const weightsQuery = useQuery({
		queryKey: ['serve-profile', selectedProfile],
		queryFn: () => getServeProfile(token, selectedProfile),
		enabled: !!token && !running && !!selectedProfile
	});
	const weightsMissing = weightsQuery.data?.weights_present === false ? String(weightsQuery.data.model ?? '') : null;

	const liveQuery = useQuery({
		queryKey: ['live'],
		queryFn: () => getLive(token),
		enabled: !!token && running,
		refetchInterval: CHECK_POLL_MS
	});
	const run = running ? (liveQuery.data?.run ?? null) : null;

	// A link's flags hold only on the link's profile: after a switch they are
	// neither shown, sent nor kept in the address, and they come back on a switch back.
	const linkApplies = !!specFromLink && selectedProfile === linkProfile;
	const shownSpec = spec === specFromLink && !linkApplies ? '' : spec;

	// The address follows the form (NAV-1), replacing the entry: changing a field is not a destination.
	useEffect(() => {
		setParams(
			(current) => {
				const next = new URLSearchParams(current);
				const values: Record<string, string> = { profile: selectedProfile, ...numbers, ot, reasoning, spec: shownSpec };
				for (const [key, value] of Object.entries(values)) {
					if (value.trim()) next.set(key, value.trim());
					else next.delete(key);
				}
				return next.toString() === current.toString() ? current : next;
			},
			{ replace: true }
		);
	}, [selectedProfile, numbers, ot, reasoning, shownSpec, setParams]);

	const problems: Partial<Record<NumberField, string>> = {};
	for (const field of NUMBER_FIELDS) {
		const problem = overrideProblem(field, numbers[field]);
		if (problem) problems[field] = problem;
	}
	const { errors, field: fieldEvents, submit } = useFieldErrors(problems, NUMBER_FIELDS);
	const valid = Object.keys(problems).length === 0;

	const noThinking = !!definition && !definition.reasoning_effort_default;
	const noSpec = !!definition && !(definition.spec ?? []).length;
	// Flags from a link are a one-off override even on a profile with none of its own.
	const linkedSpec = linkApplies && shownSpec === specFromLink ? shownSpec : '';

	const form = useMemo<ServeStartForm>(() => {
		const out: ServeStartForm = {};
		if (selectedProfile) out.profile = selectedProfile;
		for (const field of NUMBER_FIELDS) if (numbers[field].trim()) out[field] = Number(numbers[field]);
		if (ot.trim()) out.ot = ot.trim();
		if (reasoning && !noThinking) out.reasoning = reasoning;
		if (linkedSpec || (shownSpec && !noSpec)) out.spec = shownSpec;
		return out;
	}, [selectedProfile, numbers, ot, reasoning, shownSpec, linkedSpec, noThinking, noSpec]);

	// B-D5: what Start would launch, while stopped and the form is valid.
	const previewForm = useDebounced(form, PREVIEW_DEBOUNCE_MS);
	const previewQuery = useQuery({
		queryKey: ['serve-preview', previewForm],
		queryFn: () => previewServe(token, previewForm),
		enabled: !!token && !running && valid && !!previewForm.profile,
		placeholderData: keepPreviousData,
		retry: false
	});

	// -------------------------------------------------------------------
	// Log stream (SSE): a long-lived connection, not a request/response the cache can model.
	// -------------------------------------------------------------------
	const [logLines, setLogLines] = useState<LogLine[]>([]);
	const [streaming, setStreaming] = useState(false);
	const abortControllerRef = useRef<AbortController | null>(null);

	const stopLogStream = useCallback(() => {
		abortControllerRef.current?.abort();
		abortControllerRef.current = null;
		setStreaming(false);
	}, []);

	const startLogStream = useCallback(async () => {
		stopLogStream();
		setLogLines([]);
		setStreaming(true);

		// Stored before the fetch, so unmounting or stopping mid-request aborts it.
		const controller = new AbortController();
		abortControllerRef.current = controller;
		const [res] = await streamServe(token, controller).catch(() => [null] as const);

		// A newer stream (or unmount) replaced this one: leave its state alone.
		if (controller.signal.aborted) return;
		if (!res?.body) {
			setStreaming(false);
			return;
		}

		try {
			for await (const { event, data } of parseBenchmarksEventStream<{ line: string }>(res.body)) {
				if (event === 'done') break;
				if (data?.line !== undefined) {
					const text = data.line;
					setLogLines((lines) => [...lines, { n: lines.length, text }]);
				}
			}
		} catch (err) {
			// Aborted or connection closed -- not necessarily an error worth surfacing.
			console.error(err);
		}
		if (abortControllerRef.current === controller) setStreaming(false);
	}, [token, stopLogStream]);

	// Follows the log of whatever turns out to be running, started here or not (a page just opened, say): the
	// backend replays its buffered history first. A switch leaves `running` true, so it starts the stream itself.
	useEffect(() => {
		if (running) void startLogStream();
	}, [running, startLogStream]);

	useEffect(() => stopLogStream, [stopLogStream]);

	// The log is open while the model loads, since it is what says how far it is, and folded once it has, unless it
	// was opened or folded by hand.
	const [logChoice, setLogChoice] = useState<boolean | null>(null);
	const logOpen = logChoice ?? (running && !ready);
	const startMutation = useMutation({
		mutationFn: () => startServe(token, form),
		onMutate: () => {
			pressed.current = true;
			setActionError(null);
		},
		// The log is followed from the effect above, once the server is seen running.
		onSuccess: () => {
			setLinked(false);
			return queryClient.invalidateQueries({ queryKey: ['serve-check'] });
		},
		onError: (err: unknown) => setActionError({ title: "Couldn't start the model", reason: errorMessage(err) })
	});

	const stopMutation = useMutation({
		mutationFn: (jobs: 'tests'[]) => stopServe(token, jobs),
		onMutate: () => {
			pressed.current = true;
			setActionError(null);
		},
		onSuccess: async () => {
			stopLogStream();
			void queryClient.invalidateQueries({ queryKey: ['live'] });
			await queryClient.invalidateQueries({ queryKey: ['serve-check'] });
		},
		onError: (err: unknown) => {
			setActionError({ title: "Couldn't stop the model", reason: errorMessage(err) });
			// A test may have started since the last check: the next press then asks about it.
			void queryClient.invalidateQueries({ queryKey: ['serve-check'] });
		}
	});
	// Serve and Stop take each other's place, and a button that is disabled meanwhile loses the focus. It goes to
	// whichever is there now, after a start, a stop, a switch, a refusal, or a model that ended at once. Serve can be
	// held by a job that Stop was not, and the profile then takes the focus in its place.
	const acting = startMutation.isPending || stopMutation.isPending;
	useEffect(() => {
		if (acting || !pressed.current || document.activeElement !== document.body) return;
		const button = (running ? stopButton : serveButton).current;
		const next = button?.disabled ? document.getElementById('serve-profile') : button;
		next?.focus({ preventScroll: true });
	}, [acting, running]);
	const stop = () => (served?.used_by ? setAsking(true) : stopMutation.mutate([]));

	// FRM-2: Start shows every wrong override and focuses the first, instead of sending it.
	const start = () => {
		if (!valid) setOverridesOpen(true);
		if (!submit()) return;
		startMutation.mutate();
	};

	const closeProfiles = (open: boolean) => {
		setProfilesPanelOpen(open);
		if (open) return;
		// A prefilled edit link has done its job once the dialog closes.
		setParams(
			(current) => {
				const next = new URLSearchParams(current);
				for (const key of [...next.keys()]) if (isEditParam(key)) next.delete(key);
				return next;
			},
			{ replace: true }
		);
	};

	const refreshServer = () => {
		void queryClient.invalidateQueries({ queryKey: ['serve-check'] });
		void queryClient.invalidateQueries({ queryKey: ['live'] });
	};
	// Another server answers next: its log starts again, and it runs without the last one's overrides.
	const switched = (profile: string) => {
		pressed.current = true; // the button the dialog gives the focus back to can still be replaced
		setActionError(null);
		setLinked(false);
		setSelectedProfile(profile);
		setNumbers({ ngl: '', ctx: '', threads: '', parallel: '' });
		setOt('');
		setReasoning('');
		setSpec('');
		void startLogStream();
		refreshServer();
	};

	// The ones Start would send: a reasoning or spec value the profile has no use for is not.
	const overridden = Object.keys(form).filter((key) => key !== 'profile').length;
	// Open when a link brought overrides, and by Start when one is wrong.
	const [overridesOpen, setOverridesOpen] = useState(overridden > 0);

	// A link's start that waits behind the running server, until something is started or switched here.
	const [linked, setLinked] = useState(
		() => params.has('profile') || NUMBER_FIELDS.some((f) => params.has(f)) || !!spec
	);
	const waiting = running && linked && (overridden > 0 || selectedProfile !== servedProfile);

	const port = checkQuery.data?.port ?? 8090;
	const reasoningDefault = definition?.reasoning_effort_default;
	const others = entries.filter((e) => e.profile.name !== servedProfile);

	const actionFailure = actionError && (
		<div role="alert" className="text-danger text-dense flex items-start gap-1.5">
			<CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
			<p>
				{actionError.title}: {actionError.reason}
			</p>
		</div>
	);
	const previewError = valid && previewQuery.isError ? previewQuery.error : null;
	const preview = valid && !previewError ? (previewQuery.data ?? null) : null;
	const overrideFields = (
		<fieldset className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
			{NUMBER_FIELDS.map((field) => {
				const meta = NUMBER_META[field];
				const profileValue = definition ? showValue(meta.key, definition[meta.key]) : '';
				return (
					<FormField
						key={field}
						id={`serve-${field}`}
						label={<FlagLabel label={meta.label} flag={meta.flag} />}
						optional
						error={errors[field]}
						help={definition ? `The profile uses ${profileValue}.` : undefined}
					>
						{(props) => (
							<Input
								{...props}
								{...fieldEvents(field)}
								inputMode="numeric"
								autoComplete="off"
								placeholder={profileValue === '–' ? '' : profileValue}
								value={numbers[field]}
								onChange={(e) => setNumbers((n) => ({ ...n, [field]: e.target.value }))}
							/>
						)}
					</FormField>
				);
			})}
			<FormField
				id="serve-ot"
				className="sm:col-span-2"
				label={<FlagLabel label="Override tensors" flag="-ot" />}
				optional
				help={
					definition?.override_tensors
						? 'Replaces the profile’s pattern, shown as the example.'
						: 'A tensor pattern and where its tensors go, such as blk\\.1[0-9]\\.ffn_.*=CPU.'
				}
			>
				{(props) => (
					<Input
						{...props}
						autoComplete="off"
						className="font-mono"
						placeholder={definition?.override_tensors ?? ''}
						value={ot}
						onChange={(e) => setOt(e.target.value)}
					/>
				)}
			</FormField>
			<FormField
				id="serve-reasoning"
				label="Reasoning effort"
				help={noThinking ? 'This model has no thinking budget to set.' : undefined}
			>
				{(props) => (
					<ChoiceSelect
						{...props}
						value={noThinking ? '' : reasoning}
						onChange={setReasoning}
						disabled={noThinking}
						options={[
							['', reasoningDefault ? `Default (${reasoningDefault})` : 'Default'],
							['low', 'Low'],
							['medium', 'Medium'],
							['high', 'High']
						]}
					/>
				)}
			</FormField>
			<FormField
				id="serve-spec"
				label="Speculative decoding"
				help={
					linkedSpec
						? 'From the link: these flags replace the profile’s for this run.'
						: noSpec
							? 'This profile has no speculative decoding to turn off.'
							: undefined
				}
			>
				{(props) => (
					<ChoiceSelect
						{...props}
						value={noSpec && !linkedSpec ? '' : shownSpec}
						onChange={setSpec}
						disabled={noSpec && !linkApplies}
						options={[
							['', noSpec ? 'Default (off)' : 'Default (the profile’s flags)'],
							...(noSpec ? [] : [['off', 'Off'] as const]),
							...(linkApplies ? [[specFromLink, specFromLink] as const] : [])
						]}
					/>
				)}
			</FormField>
		</fieldset>
	);

	const dialogs = (
		<>
			<ConfirmDialog
				open={asking}
				onOpenChange={setAsking}
				title={`Stop ${servedProfile || 'the model'}?`}
				confirmLabel="Stop model"
				destructive
				onConfirm={() => stopMutation.mutate(['tests'])}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					(stopButton.current ?? serveButton.current)?.focus();
				}}
			>
				{served?.used_by === 'item'
					? 'This ends the single item it is answering.'
					: 'This ends the test run it is answering. The answers graded so far are kept, and the run can be resumed.'}
			</ConfirmDialog>
			<SwitchProfileDialog
				open={switchOpen}
				onOpenChange={setSwitchOpen}
				profiles={others.map((e) => [e.profile.name, profileLabel(e)] as const)}
				onSwitched={switched}
				onFailed={refreshServer}
				returnFocusTo={() => switchButton.current ?? document.getElementById('serve-profile')}
			/>
			<ProfilesPanel open={profilesPanelOpen} onOpenChange={closeProfiles} />
		</>
	);
	const checkFailed = checkQuery.isError && (
		<StatusNotice
			tone="danger"
			title="Couldn't check the server"
			details={errorMessage(checkQuery.error)}
			action={
				<Button variant="outline" size="sm" onClick={() => checkQuery.refetch()} disabled={checkQuery.isFetching}>
					{checkQuery.isFetching ? 'Checking…' : 'Check again'}
				</Button>
			}
		>
			<p>Whether a model is being served is not known. The backend may be restarting.</p>
		</StatusNotice>
	);

	const servedView = () => {
		return (
			<Panel
				id="chat-model"
				title="Chat model"
				description={`Answers chats and local tests, on port ${port}.`}
				action={
					<>
						{others.length > 0 && (
							<Button
								ref={switchButton}
								variant="outline"
								onClick={() => setSwitchOpen(true)}
								disabled={stopMutation.isPending}
							>
								<RefreshCwIcon aria-hidden data-icon="inline-start" />
								Switch profile
							</Button>
						)}
						<Button
							ref={stopButton}
							variant="outline"
							onClick={stop}
							disabled={stopMutation.isPending}
							aria-busy={stopMutation.isPending || undefined}
						>
							{stopMutation.isPending ? (
								<Spinner className="size-3.5" />
							) : (
								<SquareIcon aria-hidden data-icon="inline-start" />
							)}
							{stopMutation.isPending ? 'Stopping…' : 'Stop model'}
						</Button>
					</>
				}
			>
				{actionFailure}
				{checkFailed}
				<Facts>
					<Fact label="State">
						{ready ? (
							<Badge variant="success">
								<ActivityIcon aria-hidden data-icon="inline-start" />
								Serving
							</Badge>
						) : (
							<Badge variant="secondary">
								<LoaderCircleIcon aria-hidden data-icon="inline-start" className="animate-spin" />
								Loading
							</Badge>
						)}
						<span className="font-strong">
							{servedProfile}
							{served?.version != null && ` v${served.version}`}
						</span>
					</Fact>
					<Fact label="Up for">{run?.started_at ? uptime(Date.now() / 1000 - run.started_at) : '–'}</Fact>
					{served && <Fact label="Context">{served.ctx.toLocaleString('en')} tokens</Fact>}
					<Fact label="Configuration">
						{run?.config_id ? <span className="font-mono">{run.config_id}</span> : 'Not recorded'}
					</Fact>
					<Fact label="Used by">
						{served?.used_by ? (
							<Link
								to={routePaths.benchmarksTests}
								className="text-brand inline-flex min-h-6 items-center underline-offset-4 hover:underline pointer-coarse:min-h-11"
							>
								{served.used_by === 'item' ? 'A single test item' : 'A test run'}
							</Link>
						) : (
							'No test right now'
						)}
					</Fact>
				</Facts>
				{waiting && (
					<p className="text-foreground-muted text-dense">
						{selectedProfile === servedProfile
							? `The address holds overrides for ${selectedProfile}. Stop the model to see them here.`
							: `The address fills in a start of ${selectedProfile}${overridden > 0 ? ' with overrides' : ''}. Stop the model to see it here.`}
					</p>
				)}
				<div className="flex flex-col">
					<Disclosure
						title="Server log"
						description={ready ? 'Its latest lines, as it writes them.' : 'How far the model is in loading.'}
						level={3}
						open={logOpen}
						onOpenChange={setLogChoice}
					>
						<ServeLog lines={logLines} streaming={streaming} />
					</Disclosure>
					<Disclosure title="Command and endpoint" description="What was started, and where it answers." level={3}>
						<div className="flex flex-col gap-2">
							{served && <CopyText text={argvToText(served.argv)} what="command" />}
							<CopyText text={`http://127.0.0.1:${port}/v1`} what="endpoint" />
						</div>
					</Disclosure>
				</div>
			</Panel>
		);
	};

	const startView = () => (
		<Panel
			id="chat-model"
			title="Chat model"
			description={
				checkQuery.isLoading
					? 'Checking the server…'
					: checkQuery.isError
						? 'Its state is not known.'
						: 'Nothing is served. Chats and tests that use OpenRouter still work.'
			}
			action={
				<Button
					ref={serveButton}
					onClick={start}
					disabled={
						startMutation.isPending || !selectedProfile || unknownProfile || checkQuery.isLoading || !!blockedBy
					}
					aria-busy={startMutation.isPending || undefined}
				>
					{startMutation.isPending ? (
						<Spinner className="size-3.5" />
					) : (
						<PlayIcon aria-hidden data-icon="inline-start" />
					)}
					{startMutation.isPending ? 'Starting…' : `Serve ${selectedProfile || 'model'}`}
				</Button>
			}
		>
			{actionFailure}
			{checkFailed}
			{blockedBy && (
				<StatusNotice
					tone="pending"
					title={blockedBy.label}
					action={
						blockedBy.to && (
							<Button asChild size="sm" variant="outline">
								<Link to={blockedBy.to}>Open it</Link>
							</Button>
						)
					}
				>
					<p>It has the machine to itself. A model can be served when it ends.</p>
				</StatusNotice>
			)}
			{ended && !startMutation.isPending && (
				<StatusNotice tone="danger" title={`${ended.profile} stopped on its own`}>
					<div className="flex flex-col gap-2">
						<p>It may have failed to load, or run out of memory. The end of its log says why.</p>
						{ended.log.length > 0 && <ServeLog lines={ended.log.map((text, n) => ({ n, text }))} streaming={false} />}
					</div>
				</StatusNotice>
			)}
			{profilesQuery.isError ? (
				<LoadFailed
					what="profiles"
					error={profilesQuery.error}
					onRetry={() => profilesQuery.refetch()}
					retrying={profilesQuery.isFetching}
				/>
			) : (
				<div className="flex flex-wrap items-end gap-3">
					<FormField
						id="serve-profile"
						label="Profile"
						className="w-full sm:w-80"
						help={
							!profilesQuery.isLoading && entries.length === 0
								? 'No profiles yet. Create one under Manage profiles.'
								: undefined
						}
					>
						{(props) => (
							<ChoiceSelect
								{...props}
								value={selectedProfile}
								onChange={setSelectedProfile}
								disabled={entries.length === 0}
								placeholder={profilesQuery.isLoading ? 'Loading profiles…' : 'Choose a profile'}
								options={entries.map((e) => [e.profile.name, profileLabel(e)] as const)}
							/>
						)}
					</FormField>
					<Button variant="outline" onClick={() => setProfilesPanelOpen(true)}>
						Manage profiles
					</Button>
				</div>
			)}
			{weightsMissing && (
				<StatusNotice tone="warning" title="Weights file not found">
					<p>
						Serving fails until the model file exists at <span className="font-mono break-all">{weightsMissing}</span>.
						docs/guides/model-downloads.md says how to download it.
					</p>
				</StatusNotice>
			)}
			{refusedLinkSpec && (
				<StatusNotice tone="warning" title="Not taken from the link">
					<p>
						<span className="font-mono break-all">{refusedLinkSpec}</span> is not speculative decoding, so it is left
						out. A flag like that needs a profile version: add it to the profile’s extra arguments under Manage
						profiles.
					</p>
				</StatusNotice>
			)}
			{unknownProfile && (
				<p role="alert" className="text-danger text-dense flex items-start gap-1.5">
					<CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
					<span>There is no profile called {selectedProfile}. It may be archived: Manage profiles shows those.</span>
				</p>
			)}
			{previewError && !unknownProfile && (
				<p role="alert" className="text-danger text-dense flex items-start gap-1.5">
					<CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
					<span>These settings would be refused: {errorMessage(previewError)}</span>
				</p>
			)}
			{preview?.warning && <p className="text-warning text-dense">{preview.warning}</p>}
			<div className="flex flex-col">
				{definition && (
					<Disclosure title="Profile details" description={`Version ${definition.version}`} level={3}>
						<ProfileSummary definition={definition} />
					</Disclosure>
				)}
				<Disclosure
					title="Overrides"
					description="Change a setting for this start only. An empty field uses the profile’s value."
					level={3}
					meta={overridden > 0 && <Badge variant="secondary">{overridden} set</Badge>}
					open={overridesOpen}
					onOpenChange={setOverridesOpen}
				>
					<div className="max-w-[40rem]">{overrideFields}</div>
				</Disclosure>
				<Disclosure
					title="Command"
					description={
						preview ? (
							<>
								Recorded as <span className="font-mono">{preview.config_id}</span>
							</>
						) : !valid ? (
							'Correct the overrides to see what would run.'
						) : previewQuery.isFetching ? (
							'Working out the command…'
						) : (
							'What serving it would run.'
						)
					}
					level={3}
				>
					{preview ? (
						<CopyText text={argvToText(preview.argv)} what="command" busy={previewQuery.fetchStatus === 'fetching'} />
					) : (
						<p className="text-foreground-muted text-dense">No command to show yet.</p>
					)}
				</Disclosure>
			</div>
		</Panel>
	);

	return (
		<>
			{running ? servedView() : startView()}
			{/* Outside both: a switch that stops the old server and then fails still has its reason to show. */}
			{dialogs}
		</>
	);
}

/** Every field of the selected profile's current version in words, then its notes (#1051: nothing below a fold). */
function ProfileSummary({ definition }: { definition: ProfileEntry['version'] }) {
	const keys = (Object.keys(FIELD_META) as DefinitionKey[]).filter((key) => key !== 'notes');
	return (
		<div className="flex flex-col gap-3">
			<dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 text-dense">
				{keys.map((key) => (
					<div key={key} className="contents">
						<dt className="text-foreground-muted">{FIELD_META[key].label}</dt>
						<dd className="min-w-0 font-mono break-words">{showValue(key, definition[key])}</dd>
					</div>
				))}
			</dl>
			{definition.notes && (
				<Disclosure title="Notes" description="Why the profile is set up this way">
					<p className="text-dense max-w-[72ch] whitespace-pre-wrap">{definition.notes}</p>
				</Disclosure>
			)}
		</div>
	);
}
