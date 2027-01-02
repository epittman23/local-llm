import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
	cancelTestRun,
	fetchDatasets,
	type OneItemForm,
	parseBenchmarksEventStream,
	runOneItem,
	runSelfcheck,
	startTestRun,
	streamTestRun,
	type TestRunForm
} from '@/lib/apis/benchmarks';
import { appendNote, type DatasetEvent, datasetEventText } from './testsFormat';

export type ItemEvent = {
	type: 'item';
	benchmark: string;
	item_id: string;
	outcome: string;
	reason?: string;
	/** When it was graded, how long the answer took, and the tools it called; null for a bare answer, which has none. */
	at?: number;
	wall_ms?: number | null;
	tool_calls?: number | null;
	i: number;
	total: number;
	passed: number;
	attempted: number;
	/**
	 * This item's place in the run as received, skipped ones included. The
	 * server's `i` counts attempted items only, so a skipped item would repeat
	 * the previous number.
	 */
	n?: number;
};

/** What the one-item action reports: graded like a run item, recorded nowhere. */
export type ItemResult = {
	benchmark: string;
	item_id: string;
	model?: string;
	outcome: string;
	reason?: string;
	/** Why a suite here would leave this item out; '' when it would not. */
	excluded?: string;
	wall_ms?: number;
	content?: string;
};

export type Job = 'run' | 'fetch' | 'selfcheck' | 'item';

/** What a job was asked and of whom, from its first event; a fetch and a self-check ask no model. */
export type Asked = {
	model_entry?: string | null;
	target?: 'local' | 'cloud';
	system?: string | null;
	time_limit_s?: number | null;
	tier?: string;
	benchmarks?: string[] | null;
	benchmark?: string;
	item_id?: string;
};

type Asking = { benchmark: string; item_id: string; at: number };

/**
 * The events every Tests job streams: a suite run, a fetch, a self-check, or one item.
 * The stream replays the current or last job from its `job` header, so the page
 * picks a job back up when it is opened again; `done` and `error` carry when it ended.
 */
type JobEvent =
	| ({ type: 'job'; job: Job; started_at: number } & Asked)
	/** What the job will grade: a run's suite and its items, or every reference solution a self-check checks. */
	| {
			type: 'start';
			suite_run_id?: string;
			total: number;
			skipped: number;
			model?: string;
			window?: string | null;
			notes?: string[];
	  }
	| ({ type: 'asking' } & Asking)
	| ItemEvent
	| {
			type: 'reference';
			benchmark: string;
			item_id: string;
			outcome: string;
			reason?: string;
			i: number;
			total: number;
			passed: number;
	  }
	| { type: 'progress'; benchmark: string; message: string; total?: number }
	| ({ type: 'dataset' } & DatasetEvent)
	| { type: 'calibrated'; benchmark: string; n_checked: number; n_ungradeable: number }
	| ({ type: 'result' } & ItemResult)
	| { type: 'done'; passed?: number; attempted?: number; cancelled: boolean; ended_at?: number }
	| { type: 'error'; message: string; ended_at?: number };

/** Everything one job has said so far; `job` is null until there is one to show. */
export type JobLog = {
	job: Job | null;
	asked: Asked;
	suiteRunId: string | null;
	model: string | null;
	total: number;
	window: string | null;
	asking: Asking | null;
	items: ItemEvent[];
	notes: string[];
	result: ItemResult | null;
	done: { passed?: number; attempted?: number; cancelled: boolean } | null;
	error: string | null;
	startedAt: number | null;
};

const EMPTY: JobLog = {
	job: null,
	asked: {},
	suiteRunId: null,
	model: null,
	total: 0,
	window: null,
	asking: null,
	items: [],
	notes: [],
	result: null,
	done: null,
	error: null,
	startedAt: null
};

const withItem = (log: JobLog, item: ItemEvent): JobLog => ({
	...log,
	asking: null,
	items: [...log.items, { ...item, n: log.items.length + 1 }]
});
const withNote = (log: JobLog, line: string): JobLog => ({ ...log, notes: appendNote(log.notes, line) });

/** The log with one more event in it. A `job` header starts a clean one, so following a job twice never doubles it. */
export function withEvent(log: JobLog, data: JobEvent): JobLog {
	switch (data.type) {
		case 'job': {
			const { type: _type, job, started_at, ...asked } = data;
			return { ...EMPTY, job, asked, startedAt: started_at };
		}
		case 'start':
			return (data.notes ?? []).reduce(withNote, {
				...log,
				suiteRunId: data.suite_run_id ?? null,
				model: data.model ?? null,
				total: data.total,
				window: data.window ?? null
			});
		case 'asking':
			return { ...log, asking: { benchmark: data.benchmark, item_id: data.item_id, at: data.at } };
		case 'item':
			return withItem({ ...log, total: data.total || log.total }, data);
		case 'reference':
			// Its `total` is this benchmark's alone; the self-check's own came with `start`.
			return withItem(log, { ...data, type: 'item', attempted: data.i });
		case 'progress':
			return withNote(
				log,
				`${data.benchmark}: ${data.message}${data.total ? ` ${data.total} reference solutions` : ''}`
			);
		case 'dataset':
			return withNote(log, datasetEventText(data));
		case 'calibrated':
			return withNote(
				log,
				`${data.benchmark}: calibrated, ${data.n_checked - data.n_ungradeable}/${data.n_checked} gradeable here`
			);
		case 'result': {
			const { type: _type, ...result } = data;
			return { ...log, result };
		}
		case 'done':
			return {
				...log,
				asking: null,
				done: { passed: data.passed, attempted: data.attempted, cancelled: data.cancelled }
			};
		case 'error':
			return { ...log, asking: null, error: data.message };
		default:
			return log;
	}
}

/** What to start; `asked` is shown until the server's own header arrives. */
export type JobRequest =
	| { job: 'run'; form: TestRunForm }
	| { job: 'item'; form: OneItemForm }
	| { job: 'fetch'; form: { force?: boolean; increments?: string[] } }
	| { job: 'selfcheck' };

function askedOf(request: JobRequest): Asked {
	if (request.job !== 'run' && request.job !== 'item') return {};
	const { target, system, harness_model, time_limit_s } = request.form;
	const whom = { target, system, time_limit_s, model_entry: harness_model };
	return request.job === 'run'
		? { ...whom, tier: request.form.suite, benchmarks: request.form.benchmarks }
		: { ...whom, benchmark: request.form.benchmark, item_id: request.form.item_id };
}

/**
 * The one Tests job: what it has said so far, starting one and stopping it.
 * Opening the page picks up the job the server is running, or the last one it
 * ran; leaving it drops the stream and nothing else.
 */
export function useTestsJob(token: string) {
	const queryClient = useQueryClient();
	// The section's chip and Answers read the job from ['tests-status']: tell them at once when it starts or ends.
	const statusChanged = () => void queryClient.invalidateQueries({ queryKey: ['tests-status'] });
	const [log, setLog] = useState<JobLog>(EMPTY);
	const [running, setRunning] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	const abortControllerRef = useRef<AbortController | null>(null);

	// The elapsed time and the estimate move while a job runs.
	useEffect(() => {
		if (!running) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [running]);

	const stopStream = () => {
		abortControllerRef.current?.abort();
		abortControllerRef.current = null;
		setRunning(false);
	};

	/**
	 * Follows the Tests stream, which replays the job from its start. `attach`
	 * is opening the page: it stays idle unless the server has a job to show
	 * (a 404 means none has run since the backend started).
	 */
	const startStream = async (attach = false) => {
		stopStream();
		if (!attach) {
			setRunning(true);
			setNow(Date.now());
			setLog((prev) => ({ ...prev, startedAt: Date.now() }));
		}

		const controller = new AbortController();
		abortControllerRef.current = controller;
		const [res] = await streamTestRun(token, controller).catch(() => [null] as const);

		if (controller.signal.aborted) return;
		if (!res?.ok || !res.body) {
			setRunning(false);
			return;
		}

		let endedAt: number | undefined;
		try {
			for await (const { event, data } of parseBenchmarksEventStream<JobEvent>(res.body)) {
				// The parser can still hand over an event it had queued before the abort.
				if (controller.signal.aborted || event === 'done') break;
				if (!data) continue;
				if (data.type === 'job') setRunning(true);
				if (data.type === 'done' || data.type === 'error') endedAt = data.ended_at;
				setLog((prev) => withEvent(prev, data));
				if (data.type === 'error') break;
			}
		} catch (err) {
			console.error(err);
		}
		// A stream replaced by a newer one (or by leaving the page) leaves the page to it.
		if (abortControllerRef.current !== controller) return;
		statusChanged();
		// A replayed job keeps the time it took, not the time until it was opened again.
		setNow(endedAt ?? Date.now());
		// A fetch or a self-check changed what these say.
		void queryClient.invalidateQueries({ queryKey: ['test-datasets'] });
		void queryClient.invalidateQueries({ queryKey: ['test-options'] });
		setRunning(false);
	};

	// Pick up the job the server is running, or the last one it ran, on opening the page.
	const attachedFor = useRef('');
	useEffect(() => {
		if (!token || attachedFor.current === token) return;
		attachedFor.current = token;
		void startStream(true);
	});

	// Abort the SSE connection when leaving the page; opening it again attaches again.
	useEffect(
		() => () => {
			abortControllerRef.current?.abort();
			attachedFor.current = '';
		},
		[]
	);

	// Each job is started with a POST and followed on the one Tests stream.
	// Not awaited in onSuccess: the stream lives as long as the job, and would keep the mutation pending.
	const start = useMutation({
		mutationFn: async (request: JobRequest) => {
			if (request.job === 'fetch') return fetchDatasets(token, request.form);
			if (request.job === 'selfcheck') return runSelfcheck(token);
			if (request.job === 'item') return runOneItem(token, request.form);
			return startTestRun(token, request.form);
		},
		// Stop following the job the page opened on first, or its replay would land in this one.
		onMutate: (request) => {
			stopStream();
			setLog({ ...EMPTY, job: request.job, asked: askedOf(request) });
		},
		onSuccess: () => {
			statusChanged();
			void startStream();
		}
	});
	const cancel = useMutation({ mutationFn: () => cancelTestRun(token) });

	return {
		log,
		running,
		busy: start.isPending || running,
		/** Milliseconds since it started, up to when it ended. */
		elapsedMs: log.startedAt ? Math.max(0, now - log.startedAt) : 0,
		now,
		start: start.mutate,
		starting: start.isPending,
		/** Why the last start was refused, and which job it was. */
		refused: start.isError ? { job: start.variables.job, error: String(start.error) } : null,
		cancel: cancel.mutate,
		cancelling: cancel.isPending,
		cancelError: cancel.isError ? String(cancel.error) : null
	};
}

export type TestsJob = ReturnType<typeof useTestsJob>;
