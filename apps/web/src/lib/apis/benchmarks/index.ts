import { EventSourceParserStream } from 'eventsource-parser/stream';
import { errorBody, errorDetail, requestError } from '@/lib/apis/errors';
import { WEBUI_API_BASE_URL } from '@/lib/constants';

// -----------------------------------------------------------------------------
// SSE consumption helper
//
// This mirrors the pattern already used for chat completion streaming in
// `$lib/apis/streaming` (`createOpenAITextStream`) and the raw-response +
// `AbortController` tuple pattern used by streaming fetches elsewhere (e.g.
// `pullModel` in `$lib/apis/ollama`): the fetch function itself returns the raw `Response`
// (not `.json()`-parsed) alongside an `AbortController` so the caller can
// cancel the stream, and a small shared async generator turns
// `res.body` into parsed SSE events via `TextDecoderStream` +
// `EventSourceParserStream`. The Benchmarks SSE payloads aren't OpenAI
// chat-completion shaped, so this is a generic version of
// `createOpenAITextStream` rather than a reuse of it.
// -----------------------------------------------------------------------------

export type BenchmarksSSEEvent<T = any> = {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	event: string;
	data: T | null;
};

export async function* parseBenchmarksEventStream<T = any>(
	body: ReadableStream<Uint8Array<ArrayBuffer>>
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
): AsyncGenerator<BenchmarksSSEEvent<T>> {
	const reader = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream()).getReader();

	while (true) {
		const { value, done } = await reader.read();
		if (done) {
			break;
		}
		if (!value) {
			continue;
		}

		const eventName = value.event ?? 'message';

		let data: T | null = null;
		if (value.data) {
			try {
				data = JSON.parse(value.data);
			} catch (e) {
				console.error('Error parsing benchmarks SSE event:', e);
			}
		}

		yield { event: eventName, data };

		if (eventName === 'done') {
			break;
		}
	}
}

// -----------------------------------------------------------------------------
// Serve
// -----------------------------------------------------------------------------

export const getServeProfiles = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/serve/profiles`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getServeProfile = async (token: string = '', name: string) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/serve/profile/${encodeURIComponent(name)}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export type ServeStartForm = {
	profile?: string;
	ngl?: number;
	ctx?: number;
	threads?: number;
	parallel?: number;
	ot?: string;
	reasoning?: string;
	spec?: string;
};

export const startServe = async (token: string = '', form: ServeStartForm = {}) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/serve/start`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify(form)
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

/** Stops the served model. `stopJobs` names the test run it is answering, once its end is confirmed (a 409 otherwise). */
export const stopServe = (token: string = '', stopJobs: 'tests'[] = []) =>
	answerOf<{ stopped: boolean }>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/serve/stop`, {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				authorization: `Bearer ${token}`
			},
			body: JSON.stringify({ stop_jobs: stopJobs })
		})
	);

/** What is served (`GET /benchmarks/serve/check`). */
export type ServeCheck = {
	port: number;
	model: string | null;
	profile: string | null;
	running: boolean;
	/** Its model has loaded and it takes requests. */
	ready: boolean;
	/** The running server as it was started, and the Tests job it is answering. */
	served?: { version: number | null; ctx: number; argv: string[]; used_by: 'run' | 'item' | null } | null;
	/** The last server and the end of its log, when it stopped without being asked to. */
	ended?: { profile: string; log: string[] } | null;
};

export const checkServe = (token: string = '') =>
	answerOf<ServeCheck>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/serve/check`, {
			method: 'GET',
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);

/** The embedding model served beside the chat model (`GET /benchmarks/embedder/status`). */
export type EmbedderStatus = {
	running: boolean;
	ready: boolean;
	profile: string | null;
	model: string | null;
	config_id: string | null;
	port: number;
	log: string[];
	/** The last one stopped without being asked to. */
	ended: boolean;
};

export const getEmbedderStatus = (token: string = '') =>
	answerOf<EmbedderStatus>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/embedder/status`, {
			method: 'GET',
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);

export const startEmbedder = (token: string = '', profile: string) =>
	answerOf<{ started: boolean }>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/embedder/start`, {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				authorization: `Bearer ${token}`
			},
			body: JSON.stringify({ profile })
		})
	);

export const stopEmbedder = (token: string = '') =>
	answerOf<{ stopped: boolean }>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/embedder/stop`, {
			method: 'POST',
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);

/** A benchmark job a switch would stop (#1240). */
export type ServeJob = 'tests' | 'tune' | 'prescreen' | 'retrieval';

/** What serving another profile from the chat would stop, and why it cannot happen at all, if it cannot. Starts nothing. */
export type SwitchPreview = {
	current: { profile: string; model: string } | null;
	jobs: ServeJob[];
	blocked: string | null;
};

const servingJson = async (token: string, path: string, init: RequestInit = {}) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/serve/${path}`, {
		...init,
		headers: { Accept: 'application/json', 'Content-Type': 'application/json', authorization: `Bearer ${token}` }
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw errorDetail(await errorBody(res));
	return res.json();
};

export const previewSwitch = (token: string, profile: string): Promise<SwitchPreview> =>
	servingJson(token, `switch?${new URLSearchParams({ profile })}`);

/**
 * Stops the jobs named in `stopJobs` (the ones the owner was shown) and the served model, then serves `profile`;
 * /check's `ready` says when it has loaded. A running job not named is refused with a 409, never stopped.
 */
export const switchServe = (token: string, profile: string, stopJobs: ServeJob[]): Promise<{ started: boolean }> =>
	servingJson(token, 'switch', { method: 'POST', body: JSON.stringify({ profile, stop_jobs: stopJobs }) });

/** What Start would launch for a form, and the config_id the run would be recorded under. Starts nothing. */
export type ServePreview = {
	profile: string;
	version: number;
	argv: string[];
	config_id: string;
	config_lines: string[];
	warning: string | null;
};

/** GET /serve/preview: the form as query parameters, empty ones left out; rejects with the server's reason. */
export const previewServe = async (token: string = '', form: ServeStartForm = {}): Promise<ServePreview> => {
	const query = new URLSearchParams();
	for (const [key, value] of Object.entries(form)) {
		if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
	}
	let res: Response;
	try {
		res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/serve/preview?${query}`, {
			method: 'GET',
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		});
	} catch (err) {
		throw requestError(err);
	}
	if (!res.ok) throw errorDetail(await errorBody(res));
	return res.json();
};

// Returns the raw [Response, AbortController] tuple, matching the
// established convention for streaming fetches in this codebase (see
// `pullModel` in `$lib/apis/ollama`). Callers pass `res.body` into `parseBenchmarksEventStream`
// above to get parsed `{ event, data }` updates, the same way
// `createOpenAITextStream(res.body, ...)` is used for chat streaming.
export const streamServe = async (
	token: string = '',
	// Passed in by a caller that must be able to abort before the fetch resolves.
	controller: AbortController = new AbortController()
): Promise<[Response | null, AbortController]> => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/serve/stream`, {
		signal: controller.signal,
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	}).catch((err) => {
		console.error(err);
		error = requestError(err);
		return null;
	});

	if (error) {
		throw error;
	}

	return [res, controller];
};

// -----------------------------------------------------------------------------
// Live
// -----------------------------------------------------------------------------

/** The run being recorded, by identity only (no samples): the line above every Benchmarks page polls this. */
export const getLiveStatus = async (
	token: string = ''
): Promise<{ run: { run_id: string; model: string | null; config_id: string | null } | null }> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/live/status`, {
		method: 'GET',
		headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw errorDetail(await errorBody(res));
	return res.json();
};

/** What a Tests job is doing, as `GET /benchmarks/tests/status` reads it from the job's log. */
export type TestsStatus = {
	active: boolean;
	job: 'run' | 'fetch' | 'selfcheck' | 'item' | null;
	suite_run_id: string | null;
	started_at: number | null;
	/** How far a job that grades items has got; null until its total is known. */
	progress?: {
		done: number;
		total: number;
		outcomes: Record<string, number>;
		tier: string | null;
		model: string | null;
		model_entry: string | null;
	} | null;
};

/** A read's answer, or its error's detail thrown. Each caller writes its whole address, which tests/test_frontend_contract.py reads. */
const answerOf = async <T>(response: Promise<Response>): Promise<T> => {
	const res = await response.catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw errorDetail(await errorBody(res));
	return res.json();
};

export const getTestsStatus = (token: string = '') =>
	answerOf<TestsStatus>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/tests/status`, {
			method: 'GET',
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);

/** What a retrieval job is doing (`GET /benchmarks/retrieval/status`). */
export type RetrievalStatus = {
	active: boolean;
	job: string | null;
	started_at?: number | null;
	progress?: { stage: string; done: number; total: number; setup: string | null } | null;
};

export const getRetrievalStatus = (token: string = '') =>
	answerOf<RetrievalStatus>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/retrieval/status`, {
			method: 'GET',
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);

/** Local models answering as a chat, local models asked directly, and cloud models answering as a chat. */
export type AnswerGroup = 'chat' | 'bare' | 'cloud';

export type LeaderSetup = {
	setup: string;
	model: string;
	model_entry: string | null;
	config_id: string | null;
	effort: string | null;
	n_problems: number;
	pass_rate: number | null;
	pass_rate_ci: [number, number] | null;
	last_run: string;
};

/** The best setup on one benchmark for one kind of answer, and its test against the next best. */
export type Leader = {
	benchmark: string;
	name: string;
	group: AnswerGroup;
	block: string;
	system: string;
	item_window: string | null;
	leader: LeaderSetup;
	next_best: LeaderSetup | null;
	pair: ComparePair | null;
	/** Setups left out because they answered only part of the questions. */
	partial: number;
};

export const getLeaders = (token: string, tier: string) =>
	answerOf<{ tier: string; leaders: Leader[] }>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/overview/leaders?${new URLSearchParams({ tier })}`, {
			method: 'GET',
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);

type Ended = { id: string; ended_at: number; subject: string };

/** One thing that finished. `ended_at` is in epoch seconds. */
export type RecentEntry =
	| (Ended & { kind: 'tests'; group: AnswerGroup; tier: string; passed: number | null; attempted: number | null })
	| (Ended & { kind: 'tune'; tier: string; result: string | null })
	| (Ended & { kind: 'prescreen'; result: string })
	| (Ended & {
			kind: 'retrieval';
			result: string;
			setups: number;
			best_recall_at_5: number | null;
	  });

export const getRecent = (token: string = '') =>
	answerOf<{ recent: RecentEntry[] }>(
		fetch(`${WEBUI_API_BASE_URL}/benchmarks/overview/recent`, {
			method: 'GET',
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);

export const getLive = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/live/`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const killLive = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/live/kill`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

export const getTestOptions = async (token: string = ''): Promise<TestOptions> => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tests/options`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

/** What answers, and where the items go: none of it is the served model, bare. */
type Answering = {
	/** A Workspace model entry to answer through, as a chat would; it brings its own system prompt. */
	harness_model?: string;
	/** `cloud` sends the items to the entry's own provider, which is paid for, so the caller says it. */
	target?: 'local' | 'cloud';
	system?: string;
};

export type TestRunForm = Answering & {
	suite: string;
	profile?: string;
	/** Some of the tier's benchmarks; left out, all of them. */
	benchmarks?: string[];
	slice?: string;
	resume?: boolean;
	/** The release-date window a windowed benchmark (LiveCodeBench) draws from, YYYY-MM-DD. */
	window_min?: string;
	window_max?: string;
	/** How long one item may take, in seconds; past it the item is recorded as out of time. */
	time_limit_s?: number;
};

/** One release file of a windowed benchmark, as pinned in its adapter. */
export type WindowIncrement = {
	name: string;
	bytes: number;
	items: number;
	first: string;
	last: string;
	fetched: boolean;
};

export type TestOptions = {
	tiers: string[];
	benchmarks: string[];
	systems: string[];
	/** Per windowed benchmark: its increments, and the dates the fetched ones cover. */
	windows?: Record<string, { increments: WindowIncrement[]; date_range: [string, string] | null }>;
};

export const startTestRun = async (token: string = '', form: TestRunForm) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tests/run`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify(form)
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

/** One of the Run page's dataset requests; rejects with the server's reason. */
const testsRequest = async (token: string, path: string, body?: object) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tests/${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw errorDetail(await errorBody(res));
	return res.json();
};

/** A benchmark's dataset as GET /benchmarks/tests/datasets reports it. */
export type DatasetStatus = {
	benchmark: string;
	name: string;
	fetched: boolean;
	/** Committed to the repository: nothing to fetch, and Fetch only verifies it. */
	vendored: boolean;
	n_items: number | null;
	revision: string | null;
	fetched_at: string | null;
	calibrated_at: string | null;
	n_checked: number | null;
	n_ungradeable: number | null;
	/** Why the calibration no longer applies; '' when it does. */
	calibration_stale: string;
};

export const getDatasets = (token: string = ''): Promise<DatasetStatus[]> => testsRequest(token, 'datasets');

/** Download the datasets (all when `benchmarks` is omitted); progress arrives on the Tests stream. */
export const fetchDatasets = (
	token: string = '',
	form: { benchmarks?: string[]; force?: boolean; increments?: string[] } = {}
) => testsRequest(token, 'fetch', form);

/** Grade the datasets' own reference solutions and write the calibrations; streamed like a run. */
export const runSelfcheck = (token: string = '', form: { benchmarks?: string[] } = {}) =>
	testsRequest(token, 'selfcheck', form);

export type OneItemForm = Answering & {
	benchmark: string;
	item_id: string;
	profile?: string;
	time_limit_s?: number;
};

/** Ask and grade one item against what is being served; nothing is recorded. */
export const runOneItem = (token: string = '', form: OneItemForm) => testsRequest(token, 'item', form);

export const cancelTestRun = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tests/cancel`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

// See the comment above `streamServe` — same [Response, AbortController]
// convention, consumed via `parseBenchmarksEventStream`.
export const streamTestRun = async (
	token: string = '',
	// Passed in by a caller that must be able to abort before the fetch resolves.
	controller: AbortController = new AbortController()
): Promise<[Response | null, AbortController]> => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tests/stream`, {
		signal: controller.signal,
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	}).catch((err) => {
		console.error(err);
		error = requestError(err);
		return null;
	});

	if (error) {
		throw error;
	}

	return [res, controller];
};

// -----------------------------------------------------------------------------
// Compare
// -----------------------------------------------------------------------------

export type CompareBy = 'config' | 'benchmark' | 'failures' | 'serving';

/** One configuration on one block (`by=config`). Rates are fractions; intervals are `[lo, hi]`. */
export type CompareRow = {
	block: string;
	model: string;
	config_id: string;
	/** What was measured, unique in its block: the configuration, entry and effort in words. Names a baseline. */
	setup?: string;
	/** `local`, or the cloud connection's host. */
	target?: string;
	/** The Workspace entry that answered, or null for a result asked of llama-server directly. */
	model_entry?: string | null;
	harness_sha?: string | null;
	/** The reasoning effort it was answered at, or null when it was never recorded. */
	effort?: string | null;
	tier: string;
	benchmark: string;
	system: string;
	adapter: string;
	item_window: string | null;
	flags: Record<string, string>;
	dataset_revision: string;
	group: string;
	passed: number;
	attempted: number;
	n_problems: number;
	n_samples: number;
	n_clusters: number | null;
	se_kind: 'iid' | 'cluster';
	pass_rate: number | null;
	pass_rate_se: number | null;
	pass_rate_ci: [number, number] | null;
	prefill_tps: number | null;
	gen_tps: number | null;
	acceptance: number | null;
	passes_per_minute: number | null;
	passes_per_minute_ci: [number, number] | null;
	note: string;
	last_run: string;
	vs_baseline?: number | null;
	vs_baseline_note?: string;
};

/** Two configurations of one block, compared on the problems both answered. */
export type ComparePair = {
	a: string;
	b: string;
	n_shared: number;
	mean_diff: number | null;
	se: number | null;
	ci: [number, number] | null;
	corr: number | null;
	test: string;
	statistic: number | null;
	discordant: [number, number] | null;
	p: number | null;
	p_holm: number | null;
	significant: boolean;
	mde: number | null;
	mde_holm: number | null;
	underpowered: boolean | null;
	n_clusters: number | null;
	note: string;
};

/** One tier/benchmark/adapter/system/window/revision/answer budget: the unit comparisons are made in. */
export type CompareBlock = {
	key: string;
	tier: string;
	benchmark: string;
	adapter: string;
	system: string;
	item_window: string | null;
	dataset_revision: string | null;
	/** The answer budget (`max_tokens`) as text, or null when the results recorded none. */
	max_tokens?: string | null;
	/** Whether the app's chat pipeline answered, and where its model ran. */
	mode?: 'bare' | 'app';
	target?: 'local' | 'cloud';
	levels: string[];
	letters: Record<string, string>;
	holm_m: number;
	alpha: number;
	pairs: ComparePair[];
};

export type CompareConfigResponse = { rows: CompareRow[]; blocks: CompareBlock[]; notes: string[] };

// Response shape varies with `by`: { rows, blocks, notes } for config
// (CompareConfigResponse), { rows, notes } for failures, { columns, rows,
// notes } for benchmark, { rows, derived, notes } for serving. Left untyped
// here so the caller narrows it based on the `by` it passed.
export const getCompare = async (
	token: string = '',
	{ by, tier = null, baseline = null }: { by: CompareBy; tier?: string | null; baseline?: string | null }
) => {
	let error = null;

	const searchParams = new URLSearchParams();
	searchParams.append('by', by);
	if (tier) searchParams.append('tier', tier);
	if (baseline) searchParams.append('baseline', baseline);

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/compare/?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const exportAnswers = async (token: string = '', run: string) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/compare/export-answers`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify({ run })
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

// -----------------------------------------------------------------------------
// Answers
// -----------------------------------------------------------------------------

/** One suite run in Answers' run picker. */
export type SuiteRun = {
	suite_run_id: string;
	started_at: number;
	ended_at?: number;
	model: string;
	tier: string;
	/** The serving configuration the run measured (null for an unrecorded one). */
	config_id?: string | null;
	attempted: number;
	passed: number;
};

export const getAnswerRuns = async (token: string = '', limit: number = 20): Promise<{ runs: SuiteRun[] }> => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (limit) searchParams.append('limit', limit.toString());

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/answers/runs?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getAnswers = async (token: string = '', run: string, filter: 'failures' | 'all' | 'pass' = 'failures') => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (run) searchParams.append('run', run);
	if (filter) searchParams.append('filter', filter);

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/answers/?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getAnswerOne = async (
	token: string = '',
	{ run, benchmark, item_id, thinking = false }: { run: string; benchmark: string; item_id: string; thinking?: boolean }
) => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (run) searchParams.append('run', run);
	if (benchmark) searchParams.append('benchmark', benchmark);
	if (item_id) searchParams.append('item_id', item_id);
	searchParams.append('thinking', thinking ? 'true' : 'false');

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/answers/one?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

// -----------------------------------------------------------------------------
// Report
// -----------------------------------------------------------------------------

export type ReportForm = {
	tier?: string;
	model?: string;
	benchmark?: string;
	figures?: boolean;
	/** The page's theme: the figures are drawn in its colours. */
	theme?: 'light' | 'dark';
};

/** A report, freshly generated or saved (GET /report/ lists these). */
export type ReportAnswer = {
	markdown_url: string;
	figures: string[];
	date: string;
	windows: string[];
	/** Why there are no figure files, in words; '' when there are some. */
	figures_skipped?: string;
	filters?: { tier?: string | null; model?: string | null; benchmark?: string | null };
	theme?: string | null;
	created_at?: number;
	error?: string;
};

/** The saved reports, newest first, to reopen. */
export const listReports = async (token: string = ''): Promise<{ reports: ReportAnswer[] }> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/report/`, {
		method: 'GET',
		headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw errorDetail(await errorBody(res));
	return res.json();
};

/** One saved report by its id, however old (the listing holds the newest 50): an empty list when there is none. */
export const findReport = async (token: string, id: string): Promise<{ reports: ReportAnswer[] }> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/report/?${new URLSearchParams({ id })}`, {
		method: 'GET',
		headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
	}).catch((err) => {
		throw requestError(err);
	});
	if (!res.ok) throw errorDetail(await errorBody(res));
	return res.json();
};

export const generateReport = async (token: string = '', form: ReportForm = {}): Promise<ReportAnswer> => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/report/`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify({ figures: true, ...form })
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

// The backend returns `markdown_url`/`figures` from `generateReport` as
// origin-relative paths (e.g. "/api/v1/benchmarks/report/files/<run>/<file>")
// which is identical to what this builds (WEBUI_API_BASE_URL already equals
// `${WEBUI_BASE_URL}/api/v1`) — so those response fields can be used as-is,
// e.g. directly as an `<img src>`. This helper exists for building the same
// URL when you already know `runDir`/`filename` without re-calling
// `generateReport` (e.g. revisiting a past report from `getRecentSweeps`/
// history).
export const reportFileUrl = (runDir: string, filename: string): string =>
	`${WEBUI_API_BASE_URL}/benchmarks/report/files/${encodeURIComponent(runDir)}/${encodeURIComponent(filename)}`;

// `<img>`/`<a>` tags can't attach an `authorization` header, so an `<img
// src={reportFileUrl(...)}>` only works if the browser sends the session
// cookie for this same-origin request (this app's `getFileContentById` in
// `$lib/apis/files` relies on the same thing via `credentials: 'include'` for
// binary content it can't token-auth from a plain URL). These endpoints are
// admin-only, so if cookie auth isn't enabled/sufficient for a given
// deployment, figures embedded via `reportFileUrl` may 401 — fetch the bytes
// with this helper (which does carry the Bearer token) and render them via an
// object URL instead. For the markdown body specifically, always use this
// helper (or a plain fetch with the Authorization header) rather than a raw
// `<img>`-style URL, since markdown needs to be read as text, not displayed.
export const getReportFileText = async (token: string = '', runDir: string, filename: string) => {
	let error = null;

	const res = await fetch(reportFileUrl(runDir, filename), {
		method: 'GET',
		headers: {
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.text();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

// -----------------------------------------------------------------------------
// Tune
// -----------------------------------------------------------------------------

export type TuneStartForm = {
	profile?: string;
	tier?: string;
	benchmark?: string;
	system?: string;
	grid?: string;
	budget?: string;
	candidates?: number;
	round_items?: number;
	eta?: number;
	seed?: number;
	stages?: string[];
};

export const startTune = async (token: string = '', form: TuneStartForm = {}) => {
	let error = null;

	const body = {
		tier: 'smoke',
		budget: 'interactive',
		eta: 2,
		seed: 0,
		stages: ['explore', 'refine'],
		...form
	};

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tune/start`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify(body)
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const resumeTune = async (token: string = '', sweepId: string | null = null) => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (sweepId) searchParams.append('sweep_id', sweepId);

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tune/resume?${searchParams.toString()}`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const stopTune = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tune/stop`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getTuneStatus = async (token: string = '', sweepId: string | null = null) => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (sweepId) searchParams.append('sweep_id', sweepId);

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tune/status?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getTuneGrids = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tune/grids`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getRecentSweeps = async (token: string = '', limit: number = 20) => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (limit) searchParams.append('limit', limit.toString());

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tune/recent?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

// See the comment above `streamServe` — same [Response, AbortController]
// convention, consumed via `parseBenchmarksEventStream`.
export const streamTuneLog = async (
	token: string = '',
	sweepId: string | null = null,
	// Passed in by a caller that must be able to abort before the fetch resolves (#144).
	controller: AbortController = new AbortController()
): Promise<[Response | null, AbortController]> => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (sweepId) searchParams.append('sweep_id', sweepId);

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/tune/log?${searchParams.toString()}`, {
		signal: controller.signal,
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	}).catch((err) => {
		console.error(err);
		error = requestError(err);
		return null;
	});

	if (error) {
		throw error;
	}

	return [res, controller];
};

// -----------------------------------------------------------------------------
// Pre-screen
// -----------------------------------------------------------------------------

export type PrescreenStartForm = {
	profile?: string;
	grid?: string;
	sampler?: 'auto' | 'grid' | 'tpe';
	trials?: number;
	seed?: number;
	objective?: 'tg' | 'pp' | 'both';
	n_prompt?: number;
	n_gen?: number;
	reps?: number;
	point_timeout?: number;
	ctx_checks?: number;
	load_timeout?: number;
};

export const getPrescreenGrids = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/grids`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const startPrescreen = async (token: string = '', form: PrescreenStartForm = {}) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/start`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify(form)
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const cancelPrescreen = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/cancel`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getPrescreenSweeps = async (token: string = '', limit: number = 20) => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (limit) searchParams.append('limit', limit.toString());

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/sweeps?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

/** One pre-screen's whole detail, or null when there is no such sweep (a 404 is a state, not a failure). */
export const getPrescreenSweep = async (token: string = '', sweepId: string) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/sweeps/${encodeURIComponent(sweepId)}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (res.status === 404) return null;
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

// See the comment above `streamServe` — same [Response, AbortController]
// convention, consumed via `parseBenchmarksEventStream`. Each event is the
// sweep's whole detail, as `getPrescreenSweep` returns it.
export const streamPrescreen = async (
	token: string = '',
	sweepId: string
): Promise<[Response | null, AbortController]> => {
	const controller = new AbortController();
	let error = null;

	const searchParams = new URLSearchParams();
	searchParams.append('sweep_id', sweepId);

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/stream?${searchParams.toString()}`, {
		signal: controller.signal,
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	}).catch((err) => {
		console.error(err);
		error = requestError(err);
		return null;
	});

	if (error) {
		throw error;
	}

	return [res, controller];
};

export const getPrescreenDashboard = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/dashboard`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const startPrescreenDashboard = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/dashboard/start`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const stopPrescreenDashboard = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/benchmarks/prescreen/dashboard/stop`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};
