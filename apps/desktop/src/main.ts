// Local LLM's desktop app: opens the server's own pages in a window of their
// own, so the desktop and the browser run the same app from the same origin.
// When the server is this machine, it also starts the local stack (through
// the root Makefile's `make backend`) if nothing is running, and stops what
// it started when it closes. A stack started elsewhere, from a terminal, is
// connected to as it is and left running. docs/guides/desktop.md has the
// whole picture.

import { type ChildProcess, execFile } from 'node:child_process';
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	app,
	BrowserWindow,
	dialog,
	type IpcMainInvokeEvent,
	ipcMain,
	Menu,
	type Rectangle,
	screen,
	session,
	shell,
	type WebContents,
	type WebPreferences
} from 'electron';
import {
	type Bounds,
	configProblem,
	DEFAULT_SERVER_URL,
	type DesktopConfig,
	isLocalOrigin,
	isRepoRoot,
	localPort,
	normalizeServerUrl,
	readConfig,
	relaunchArgs,
	resolveServerUrl,
	type ServerOverride,
	serverOverride,
	updateConfig
} from './config';
import { classifyOpen, isAllowedFrameNavigation, isAllowedPermission, isAppPage } from './policy';
import {
	createProgress,
	type Progress,
	type ProgressEvent,
	reduce,
	SHUTDOWN,
	STARTUP_ATTACH,
	STARTUP_OWN,
	STARTUP_STOP_EARLIER,
	startupRemote
} from './progress';
import {
	bootId,
	buildUiCommand,
	buildUpdateCommand,
	childEnv,
	composeDownCommand,
	DEV_SERVER_IDENTITY_PATH,
	DEV_SERVER_URL,
	decideStart,
	fetchText,
	groupAlive,
	type Held,
	isAdoptable,
	isOwnDevServer,
	isUiStale,
	type LlamaRecord,
	LogTail,
	listenerPid,
	loginShell,
	makeBackendCommand,
	type OwnedRecord,
	ownedAction,
	parseOwned,
	portState,
	probe,
	readProcStat,
	recordedLlamaPids,
	refuseMessage,
	runInShell,
	runningServices,
	type StopResult,
	servedLlama,
	servicesUp,
	shellQuote,
	spawnInGroup,
	stopGroup,
	swapBuild,
	waitUntilReady,
	watchBackend
} from './stack';
import {
	type Baseline,
	Checkout,
	NO_UPDATE,
	type RefreshFailure,
	type RunGit,
	type UpdateState,
	Updates
} from './updates';

const STATUS_HTML = join(__dirname, '..', 'static', 'status.html');
const ICON = app.isPackaged
	? join(process.resourcesPath, 'icon.png')
	: join(__dirname, '..', '..', 'web', 'public', 'icon-512.png');

// userData is ~/.config/Local LLM: package.json's productName, the same in
// development (`electron .`) and packaged, so both share one session.
const USER_DATA = app.getPath('userData');
const CONFIG_FILE = join(USER_DATA, 'config.json');
const OWNED_FILE = join(USER_DATA, 'owned.json');
const LOG_FILE = join(USER_DATA, 'logs', 'backend.log');
/** uvicorn's reloader watches this folder alone; rewriting the file in it replaces the backend process. */
const RELOAD_DIR = join(USER_DATA, 'reload');
const RELOAD_TRIGGER = join(RELOAD_DIR, 'refresh.py');
/** There while the backend is replaced rather than stopped, so it leaves the served model (utils/refresh.py). */
const REFRESH_MARKER = join(USER_DATA, 'refresh');
/** A served model that outlived its backend into the next launch, by pid and start time, until a backend is ready to take it back. */
const LEFT_LLAMA_FILE = join(USER_DATA, 'llama.json');

// 'stopped': a forced stop left a llama-server and the dialog offers to stop it;
// nothing of the stack is left to stop, so any way of quitting just exits (#421).
type Phase = 'idle' | 'starting' | 'running' | 'failed' | 'stopping' | 'stopped';

let phase: Phase = 'idle';
let config: DesktopConfig;
/** The origin the app window shows; '' until it opens, which denies everything. */
let appOrigin = '';
let mainWindow: BrowserWindow | null = null;
let statusWindow: BrowserWindow | null = null;
type StatusView = 'options' | 'progress' | 'settings';
let statusView: StatusView = 'progress';
let progress: Progress = createProgress('startup', 'Starting local-llm', [], Date.now());
/** The stack this app started (or adopted) and so must stop. */
let owned: {
	pgid: number;
	child?: ChildProcess;
	exitCode?: number | null;
	/** Its one SIGINT is sent already; a second would make uvicorn skip its teardown. */
	interrupted?: boolean;
} | null = null;
let buildChild: ChildProcess | null = null;
let tail: LogTail | null = null;
let startAbort: AbortController | null = null;
/** The stop of a stack an earlier launch started, while it runs (#431). */
let earlierStop: Promise<StopResult> | null = null;

class Cancelled extends Error {}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function buildInfoRepo(): string {
	try {
		return JSON.parse(readFileSync(join(__dirname, 'build-info.json'), 'utf8')).repoRoot;
	} catch {
		return join(app.getPath('home'), 'local-llm');
	}
}

function storedConfig(): DesktopConfig {
	return readConfig(CONFIG_FILE, { serverUrl: DEFAULT_SERVER_URL, repoPath: buildInfoRepo() });
}

/** Set by a save in Settings, which replaces the override for the rest of this launch (#424). */
let overrideReplaced = false;

/** The `--server-url` / LLLM_SERVER_URL this launch still uses in place of the stored setting. */
function activeOverride(): ServerOverride | null {
	return overrideReplaced ? null : serverOverride(process.argv, process.env);
}

type StartOptions = Pick<DesktopConfig, 'autoUpdate' | 'verboseBoot' | 'showStartOptions'>;

/** What the Start Options window chose, used by this launch even when it could not be saved; Settings replaces it. */
let launchOptions: StartOptions = {};
/** Why those choices were not saved, for the startup dialog's first step. */
let optionsProblem: string | undefined;

/** The stored settings, with `--server-url` / LLLM_SERVER_URL applied on top (never saved). */
function loadConfig(): DesktopConfig {
	const stored = storedConfig();
	const [argv, env] = overrideReplaced ? [[], {}] : [process.argv, process.env];
	return { ...stored, ...launchOptions, serverUrl: resolveServerUrl(argv, env, stored.serverUrl) };
}

/** config.json as written, or null when there is none to read. */
function storedText(): string | null {
	try {
		return readFileSync(CONFIG_FILE, 'utf8');
	} catch {
		return null;
	}
}

// --- The progress window -------------------------------------------------------

let sendTimer: NodeJS.Timeout | undefined;

function dispatch(event: ProgressEvent): void {
	setProgress(reduce(progress, event));
}

/** Snapshots go to the window at most ten times a second; a build prints thousands of lines. */
function setProgress(next: Progress): void {
	progress = next;
	if (sendTimer) return;
	sendTimer = setTimeout(() => {
		sendTimer = undefined;
		statusWindow?.webContents.send('status:update', progress);
	}, 100);
}

function openStatus(view: StatusView): void {
	statusView = view;
	if (!statusWindow) {
		statusWindow = new BrowserWindow({
			// The page colour of the dark theme (static/status.css), so the window
			// is never white before its page paints.
			backgroundColor: '#121916',
			// A fixed size (minimum = maximum) is what tiling compositors such
			// as Hyprland and sway take as "float this", so the dialog opens
			// floating and centred instead of being tiled like the app window.
			width: 560,
			height: 480,
			resizable: false,
			maximizable: false,
			fullscreenable: false,
			center: true,
			title: 'local-llm',
			icon: ICON,
			autoHideMenuBar: true,
			show: false,
			webPreferences: {
				preload: join(__dirname, 'status-preload.js'),
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false
			}
		});
		statusWindow.setMenu(null);
		statusWindow.once('ready-to-show', () => statusWindow?.show());
		statusWindow.on('close', (event) => {
			// Closing the dialog mid-startup cancels it; mid-shutdown it can't
			// be closed; a failed start just quits.
			if (phase === 'starting') {
				event.preventDefault();
				void shutdown();
			} else if (phase === 'stopping') {
				event.preventDefault();
			}
		});
		statusWindow.on('closed', () => {
			statusWindow = null;
		});
		void statusWindow.loadFile(STATUS_HTML);
	} else {
		statusWindow.webContents.send('status:view', view);
		statusWindow.show();
		statusWindow.focus();
	}
}

// --- The app window --------------------------------------------------------------

function appWebPreferences(): WebPreferences {
	return {
		preload: join(__dirname, 'preload.js'),
		sandbox: true,
		contextIsolation: true,
		nodeIntegration: false,
		webviewTag: false,
		additionalArguments: [`--lllm-desktop-version=${app.getVersion()}`]
	};
}

/** Saved bounds, if they still overlap a connected display. */
function savedBounds(): Partial<Rectangle> {
	const b = config.bounds;
	if (!b) return { width: 1280, height: 860 };
	const area = screen.getDisplayMatching(b).workArea;
	const overlaps =
		b.x < area.x + area.width && b.x + b.width > area.x && b.y < area.y + area.height && b.y + b.height > area.y;
	return overlaps ? b : { width: b.width, height: b.height };
}

function saveBounds(bounds: Bounds): void {
	try {
		// Only the bounds: the rest of the file stays as written (#437).
		updateConfig(CONFIG_FILE, { bounds });
	} catch {
		// Not worth interrupting a close for.
	}
}

/**
 * Saves the app window's size before a quit destroys it: destroy() and
 * app.exit() emit no 'close', so only the window's own close button saved
 * it before (#425).
 */
function saveWindowBounds(): void {
	if (mainWindow && !mainWindow.isDestroyed()) saveBounds(mainWindow.getNormalBounds());
}

function openApp(url: string): Promise<void> {
	// Every startup path awaits before it gets here; a stop begun meanwhile (a
	// Cancel during the last probe) owns the dialog, and no window opens (#423).
	if (phase !== 'starting') return Promise.resolve();
	appOrigin = new URL(url).origin;
	dispatch({ type: 'begin', step: 'open', at: Date.now() });
	const win = new BrowserWindow({
		...savedBounds(),
		// The app's default theme is dark (apps/web/src/lib/theme.ts): no white
		// window while the server's page loads.
		backgroundColor: '#121916',
		minWidth: 480,
		minHeight: 400,
		title: 'local-llm',
		icon: ICON,
		autoHideMenuBar: true,
		show: false,
		webPreferences: appWebPreferences()
	});
	mainWindow = win;
	win.on('close', (event) => {
		saveBounds(win.getNormalBounds());
		if (owned && phase === 'running') {
			event.preventDefault();
			void shutdown();
		}
	});
	win.on('closed', () => {
		mainWindow = null;
	});
	return new Promise((resolve) => {
		win.once('ready-to-show', () => {
			// A stop that began while the page loaded owns the dialog and the
			// phase; this window is already destroyed, and must not reopen (#423).
			if (phase !== 'starting') {
				if (!win.isDestroyed()) win.destroy();
				resolve();
				return;
			}
			// Shown before the dialog closes, or no window would be left
			// open for a moment and the app would quit.
			win.show();
			dispatch({ type: 'complete', at: Date.now() });
			phase = 'running';
			// A backend is up here, this app's or a terminal's, and has taken back what an earlier one left.
			if (isLocalOrigin(new URL(config.serverUrl).origin)) rmSync(LEFT_LLAMA_FILE, { force: true });
			if (owned) pollLlama();
			startLooking();
			if (statusView === 'progress') statusWindow?.destroy();
			resolve();
		});
		// A stop's blank page aborts a load still in flight (#803); that is expected.
		win.loadURL(url).catch((error: unknown) => {
			if ((error as { code?: unknown } | null)?.code !== 'ERR_ABORTED')
				console.error('The app page did not load:', error);
		});
	});
}

// --- Starting ------------------------------------------------------------------

function fail(message: string): void {
	phase = 'failed';
	dispatch({ type: 'fail', message, at: Date.now() });
}

async function waitReady(
	origin: string,
	signal: AbortSignal,
	stopped: () => string | null,
	watchLog = false
): Promise<void> {
	const done = await waitUntilReady(
		{
			ready: async () => (await probe(`${origin}/ready`)) === 200,
			cancelled: () => signal.aborted,
			stopped,
			activity: watchLog ? () => statSync(LOG_FILE, { throwIfNoEntry: false })?.size : undefined,
			sleep,
			now: Date.now
		},
		origin
	);
	if (!done) throw new Cancelled();
}

/** Written whole or not at all (#649): a kill or a full disk mid-write must not leave half a record. */
function writeOwned(record: OwnedRecord): void {
	mkdirSync(USER_DATA, { recursive: true });
	writeFileSync(`${OWNED_FILE}.tmp`, `${JSON.stringify(record)}\n`);
	renameSync(`${OWNED_FILE}.tmp`, OWNED_FILE);
}

function readOwned(): OwnedRecord | null {
	try {
		return parseOwned(readFileSync(OWNED_FILE, 'utf8'));
	} catch {
		return null;
	}
}

/** What the backend's `/check` says is served, asked as the signed-in admin whose cookie the app window holds (#434). */
async function checkServe(origin: string): Promise<{ running: boolean; port: number } | null> {
	try {
		// The cookie lives under the page actually loaded: the dev server's origin in dev-server mode.
		let cookie: Electron.Cookie | undefined;
		for (const url of appOrigin && appOrigin !== origin ? [appOrigin, origin] : [origin]) {
			[cookie] = await session.defaultSession.cookies.get({ url, name: 'token' });
			if (cookie) break;
		}
		if (!cookie) return null;
		const response = await fetch(`${origin}/api/v1/benchmarks/serve/check`, {
			headers: { Authorization: `Bearer ${cookie.value}` },
			redirect: 'error',
			signal: AbortSignal.timeout(1500)
		});
		if (!response.ok) return null;
		const body = (await response.json()) as { running?: unknown; port?: unknown };
		return body.running === true && Number.isInteger(body.port)
			? { running: true, port: body.port as number }
			: { running: false, port: 0 };
	} catch {
		return null;
	}
}

let learning: Promise<void> | null = null;
let llamaPoll: ReturnType<typeof setInterval> | null = null;

/**
 * Records, in owned.json, the llama-server the owned backend serves, so a
 * forced stop offers that one and no other llama-server the user runs (#434).
 * Learned only while the stack runs; a server that cannot be told keeps the
 * earlier record, and with none recorded nothing is offered.
 */
function learnLlama(): Promise<void> {
	if (!owned) return Promise.resolve();
	learning ??= (async () => {
		try {
			const found = await servedLlama({
				check: () => checkServe(new URL(config.serverUrl).origin),
				listener: listenerPid,
				stat: readProcStat
			});
			const record = readOwned();
			if (!found || !record || !owned || record.pgid !== owned.pgid) return;
			if (record.llama?.pid === found.pid && record.llama.startTicks === found.startTicks) return;
			writeOwned({ ...record, llama: found });
		} catch {
			// Not learned this time; the next poll tries again.
		} finally {
			learning = null;
		}
	})();
	return learning;
}

/** The stack runs, so its served llama-server may appear at any time; ask now and every 10 s. */
function pollLlama(): void {
	if (llamaPoll) return;
	void learnLlama();
	llamaPoll = setInterval(() => void learnLlama(), 10_000);
	llamaPoll.unref();
}

/**
 * Marks the record as stopping, just before its one SIGINT (#649): a launch
 * after a crash from here on waits for that stack, forcing it if need be,
 * instead of adopting it or signalling it a second time, which makes uvicorn
 * skip its teardown. A record that cannot be marked is removed: a stack left
 * running is better than a second SIGINT.
 */
function markStopping(record: OwnedRecord): void {
	try {
		writeOwned({ ...record, stopping: true });
	} catch {
		forgetRecord();
	}
}

/** Removes owned.json; a failure must not keep a stop from going on. */
function forgetRecord(): void {
	try {
		rmSync(OWNED_FILE, { force: true });
	} catch {
		// Nothing more can be done about it here.
	}
}

/** A fresh log per started stack; the previous one is kept beside it as backend.log.1. */
function rotateLog(): void {
	mkdirSync(join(USER_DATA, 'logs'), { recursive: true });
	if (existsSync(LOG_FILE)) renameSync(LOG_FILE, `${LOG_FILE}.1`);
	writeFileSync(LOG_FILE, '');
}

function followLog(fromEnd: boolean): void {
	tail?.stop();
	tail = new LogTail(LOG_FILE, (line) => dispatch({ type: 'line', text: line, at: Date.now() }));
	tail.start(fromEnd);
}

function runBuild(command: string, signal: AbortSignal): Promise<number | null> {
	return new Promise((resolve, reject) => {
		const child = spawnInGroup(command, LOG_FILE, childEnv(process.env));
		buildChild = child;
		child.once('error', reject);
		child.once('exit', (code) => {
			buildChild = null;
			if (signal.aborted) reject(new Cancelled());
			else resolve(code);
		});
	});
}

/** Set by Restart now for the launch it begins, which has been asked for already; read once. */
const SKIP_START_OPTIONS = 'LLLM_SKIP_START_OPTIONS';

/**
 * The first thing a launch does: asks for the start options, or starts at once
 * when "Don't ask again" was ticked, when Restart now began this launch, or
 * when the server is remote, where nothing is started here.
 */
function begin(): void {
	const skip = Boolean(process.env[SKIP_START_OPTIONS]);
	delete process.env[SKIP_START_OPTIONS];
	config = loadConfig();
	if (skip || config.showStartOptions === false || !isLocalOrigin(config.serverUrl)) void startup();
	else openStatus('options');
}

/** The choices among `input` that are really booleans; an absent one leaves the stored value alone. */
function startOptions(input: StartOptions | undefined): StartOptions {
	const options: StartOptions = {};
	if (typeof input?.autoUpdate === 'boolean') options.autoUpdate = input.autoUpdate;
	if (typeof input?.verboseBoot === 'boolean') options.verboseBoot = input.verboseBoot;
	if (typeof input?.showStartOptions === 'boolean') options.showStartOptions = input.showStartOptions;
	return options;
}

/** Start in the Start Options window: saves the choices and starts, saved or not. */
function startFromOptions(input: StartOptions): void {
	if (phase !== 'idle') return;
	launchOptions = startOptions(input);
	try {
		if (!updateConfig(CONFIG_FILE, launchOptions)) {
			optionsProblem =
				'The start options were not saved, because config.json cannot be read as settings. Save them in Settings.';
		}
	} catch (error) {
		optionsProblem = `Could not save the start options: ${error instanceof Error ? error.message : String(error)}`;
	}
	// Shown at once: the first checks can take a second or two before they have a step to show.
	progress = createProgress('startup', 'Starting local-llm', [], Date.now());
	statusWindow?.webContents.send('status:update', progress);
	openStatus('progress');
	void startup();
}

async function startup(): Promise<void> {
	phase = 'starting';
	config = loadConfig();
	updates = null;
	backendLost = false;
	const origin = config.serverUrl;
	// A stored server URL set aside for the default is said, not silent (#437);
	// not while an override is what this launch uses instead.
	const problem =
		[activeOverride() ? null : configProblem(storedText()), optionsProblem].filter(Boolean).join(' ') || undefined;
	const abort = new AbortController();
	startAbort = abort;
	const now = Date.now;

	try {
		const record = readOwned();
		const earlier = ownedAction(
			record,
			isAdoptable(record, readProcStat),
			origin,
			config.repoPath,
			isLocalOrigin(origin)
		);
		if (earlier === 'stop' && record) {
			const left = await stopEarlier(record);
			// Cancelled while it stopped: shutdown() saw the stop through and quit.
			if (abort.signal.aborted) return;
			if (left) return fail(left);
		}

		if (!isLocalOrigin(origin)) {
			setProgress(createProgress('startup', 'Connecting to local-llm', startupRemote(origin), now()));
			openStatus('progress');
			dispatch({ type: 'begin', step: 'check', at: now(), detail: problem });
			if ((await probe(`${origin}/health`, 5000)) === null) {
				return fail(`Nothing answered at ${origin}. Check the address in Settings, or retry.`);
			}
			dispatch({ type: 'finish', step: 'check', at: now() });
			return await openApp(origin);
		}

		const port = localPort(origin);
		const adoptable = earlier === 'adopt';
		const repo = config.repoPath;
		const webDir = join(repo, 'apps', 'web');
		const [health, dev] = await Promise.all([
			probe(`${origin}/health`),
			fetchText(`${DEV_SERVER_URL}${DEV_SERVER_IDENTITY_PATH}`)
		]);
		// No answer is not nothing running (#422): a backend starting, reloading
		// or too busy to answer still holds the port, and a `make backend` brings
		// the services up before its backend listens. A managed origin is
		// 127.0.0.1 or localhost, and `make backend` listens on 127.0.0.1.
		let held: Held | undefined;
		if (health === null && !adoptable) {
			if ((await portState('127.0.0.1', port)) === 'held') held = 'port';
			else if (((await servicesUp(repo, childEnv(process.env))) ?? 0) > 0) held = 'services';
		}
		const plan = decideStart({
			origin,
			local: true,
			backendUp: health !== null,
			// Only this checkout's `make frontend`, not whatever else took :5174 (#432).
			devServerUp: isOwnDevServer(dev, webDir),
			adoptable,
			// Only worth walking apps/web for when the stack is about to be started.
			uiStale: health === null && !adoptable && !held && existsSync(webDir) ? await isUiStale(webDir) : false,
			port,
			held
		});

		if (plan.mode === 'refuse' && plan.held) {
			setProgress(createProgress('startup', 'Starting local-llm', STARTUP_OWN, now()));
			openStatus('progress');
			dispatch({ type: 'begin', step: 'check', at: now(), detail: problem });
			return fail(refuseMessage(plan.held, origin, port, repo));
		}

		if (plan.mode === 'attach' || plan.mode === 'adopt') {
			setProgress(createProgress('startup', 'Starting local-llm', STARTUP_ATTACH, now()));
			openStatus('progress');
			const found =
				plan.mode === 'adopt' ? 'found the backend this app started earlier' : `found a running backend at ${origin}`;
			dispatch({ type: 'begin', step: 'check', at: now(), detail: problem ? `${found}. ${problem}` : found });
			dispatch({ type: 'begin', step: 'ready', at: now() });
			const adopted = plan.mode === 'adopt' && record ? record.pgid : null;
			if (adopted) {
				owned = { pgid: adopted };
				followLog(true);
				if (config.autoUpdate && record?.baseline && plan.loadUrl === origin) {
					updates = createUpdates(repo, origin, record.baseline);
				}
			}
			const ended = adopted ? watchBackend(adopted) : () => false;
			// A terminal's backend may take its time; the adopted one must still be there.
			await waitReady(origin, abort.signal, () => {
				if (ended()) interruptOwned();
				return adopted && !groupAlive(adopted)
					? 'The backend this app started earlier has stopped. Retry to start it again.'
					: null;
			});
			dispatch({ type: 'finish', step: 'ready', at: now() });
			return await openApp(plan.loadUrl);
		}

		setProgress(createProgress('startup', 'Starting local-llm', STARTUP_OWN, now()));
		openStatus('progress');
		dispatch({ type: 'begin', step: 'check', at: now(), detail: problem });
		if (!isRepoRoot(repo)) {
			return fail(`No local-llm checkout at ${repo}. Set the repository folder in Settings.`);
		}
		dispatch({ type: 'finish', step: 'check', at: now() });
		rotateLog();
		followLog(false);
		// Before the build and the start, so an edit made during them is still found.
		const baseline = config.autoUpdate && plan.loadUrl === origin ? await firstBaseline(repo) : null;
		if (abort.signal.aborted) throw new Cancelled();

		if (plan.buildUi) {
			dispatch({ type: 'begin', step: 'build', at: now() });
			const code = await runBuild(buildUiCommand(repo), abort.signal);
			if (code !== 0) return fail(`Building the interface stopped (exit code ${code}). The log below shows the cause.`);
			dispatch({ type: 'finish', step: 'build', at: now() });
		} else {
			dispatch({
				type: 'skip',
				step: 'build',
				reason: plan.loadUrl === DEV_SERVER_URL ? 'the dev server is running' : 'up to date',
				at: now()
			});
		}

		const env = childEnv(process.env, {
			LLLM_STOP_JOBS_ON_SHUTDOWN: 'true',
			...(baseline && { LLLM_REFRESH_MARKER: REFRESH_MARKER })
		});
		const child = spawnInGroup(makeBackendCommand(repo, port, baseline ? RELOAD_DIR : undefined), LOG_FILE, env);
		// A login shell that cannot be spawned gives no pid and then emits
		// 'error', which with no listener is an uncaught exception (#433).
		const spawnError = new Promise<Error>((resolve) => child.once('error', resolve));
		if (!child.pid) {
			const error = await Promise.race([spawnError, sleep(1000).then(() => null)]);
			if (abort.signal.aborted) throw new Cancelled();
			return fail(
				`Could not start the server${error ? ` (${error.message})` : ''}. Check that make and the login shell work in a terminal.`
			);
		}
		const started = { pgid: child.pid, child, exitCode: undefined as number | null | undefined };
		owned = started;
		writeOwned({
			pgid: child.pid,
			startTicks: readProcStat(child.pid)?.startTicks ?? '',
			origin,
			repo,
			...(baseline && { baseline })
		});
		if (baseline) updates = createUpdates(repo, origin, baseline);
		const ended = baseline ? watchBackend(child.pid) : () => false;
		child.once('exit', (code) => {
			started.exitCode = code;
		});

		await waitReady(
			origin,
			abort.signal,
			() => {
				// Under the reloader `make` outlives a backend that failed to start: ended here, it exits as it would have.
				if (ended()) interruptOwned();
				return started.exitCode === undefined
					? null
					: `The server stopped before it was ready (exit code ${started.exitCode}). The log below shows the cause.`;
			},
			true
		);
		dispatch({ type: 'finish', step: 'backend', at: now() });
		await openApp(plan.loadUrl);
	} catch (error) {
		if (error instanceof Cancelled) return;
		fail(error instanceof Error ? error.message : String(error));
		if (owned && !groupAlive(owned.pgid)) forgetOwned();
	}
}

/**
 * Stops the stack an earlier launch started for another server address or
 * checkout (#431), the way closing the app would, before this launch goes on.
 * If it has to be forced, compose is brought down in its own checkout. Gives
 * what is left running after a forced stop, or null.
 */
async function stopEarlier(record: OwnedRecord): Promise<string | null> {
	setProgress(createProgress('startup', 'Starting local-llm', STARTUP_STOP_EARLIER, Date.now()));
	openStatus('progress');
	dispatch({
		type: 'begin',
		step: 'earlier',
		at: Date.now(),
		detail: record.stopping
			? 'an earlier launch began stopping it; waiting for it to finish'
			: record.origin
				? `started for ${record.origin}`
				: undefined
	});
	// One an earlier launch began stopping was sent its SIGINT then (#649).
	clearMarker();
	if (!record.stopping) markStopping(record);
	followLog(true);
	const repo = record.repo ?? config.repoPath;
	const env = childEnv(process.env);
	// Kept, so a quit meanwhile waits for it (forced if need be) instead of leaving it half-stopped.
	const stop = stopGroup(
		record.pgid,
		{
			kill: process.kill,
			sleep,
			now: Date.now,
			composeDown: () => runInShell(composeDownCommand(repo), env, 60_000),
			leftoverLlama: async () => recordedLlamaPids(readOwned()?.llama, readProcStat),
			onTimeout: () => {
				dispatch({ type: 'timeout', step: 'earlier', at: Date.now() });
				dispatch({
					type: 'begin',
					step: 'force',
					at: Date.now(),
					detail: 'killing the process group, then docker compose down'
				});
			}
		},
		{ interrupt: !record.stopping }
	);
	// Forgotten once it is gone, before a quit waiting on it exits.
	earlierStop = stop.then((result) => {
		forgetRecord();
		return result;
	});
	const result = await earlierStop;
	earlierStop = null;
	tail?.stop();
	tail = null;
	if (!result.forced) {
		dispatch({ type: 'finish', step: 'earlier', at: Date.now() });
		return null;
	}
	dispatch({ type: 'finish', step: 'force', at: Date.now() });
	const left = await runningServices(repo, env);
	const problems = [
		left === null ? 'docker compose ps failed, so its services may still be running' : '',
		left ? `${left} of its ${left === 1 ? 'containers is' : 'containers are'} still there` : '',
		result.llama.length > 0 ? `a llama-server is still running (pid ${result.llama.join(', ')})` : ''
	].filter(Boolean);
	return problems.length > 0
		? `The backend an earlier launch started had to be forced to stop, and ${problems.join('; ')}. ` +
				`\`docker compose -f ${join(repo, 'infra', 'docker-compose.yml')} down\` stops the services. Retry once they are stopped.`
		: null;
}

// --- Updates ---------------------------------------------------------------------

/** Finds and applies updates to the stack this app started, when that is on; null otherwise. */
let updates: Updates | null = null;
let lookTimer: ReturnType<typeof setInterval> | null = null;
/** A refresh failed and nothing has brought the backend back since. */
let backendLost = false;
/** This launch ends in another one. */
let relaunching = false;
/** App windows that still show the page from before an update. */
const outdated = new Set<number>();

/** How often the checkout is looked at, and every how many looks GitHub is asked. */
const LOOK_MS = 30_000;
const FETCH_EVERY = 10;
/** How long an old backend may go on answering before the update counts as not begun. */
const REFRESH_BEGIN_MS = 45_000;
/** How long a quit waits for a backend being replaced. */
const UPDATE_QUIT_MS = 60_000;
/** How often, half a second apart, a backend about to be replaced is asked which one it is. */
const BOOT_ID_TRIES = 20;
const NOT_REPLACED = 'The server did not restart for the update.';

function clearMarker(): void {
	try {
		rmSync(REFRESH_MARKER, { force: true });
	} catch {
		// The backend clears it at its next start too.
	}
}

/** Sends the group its one SIGINT, for a backend that failed under a reloader that lives on. */
function interruptOwned(): void {
	if (!owned || owned.interrupted) return;
	owned.interrupted = true;
	const record = readOwned();
	if (record?.pgid === owned.pgid) markStopping(record);
	try {
		process.kill(-owned.pgid, 'SIGINT');
	} catch {
		// Gone already.
	}
}

const runGit =
	(repo: string): RunGit =>
	(args, extra, shell = false) =>
		new Promise((resolve) => {
			const env = childEnv(process.env, { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...extra });
			const full = ['-C', repo, ...args];
			const [file, argv] = shell ? [loginShell(env), ['-lc', `git ${full.map(shellQuote).join(' ')}`]] : ['git', full];
			execFile(file, argv, { env, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
				const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
				resolve({ code, stdout, stderr: stderr || (error && code !== 0 ? error.message : '') });
			});
		});

const checkoutOf = (repo: string) => new Checkout(repo, join(USER_DATA, 'updates'), runGit(repo));

function logLine(line: string): void {
	try {
		appendFileSync(LOG_FILE, `${line}\n`);
	} catch {
		// The log is a help, not a condition.
	}
}

/** What the stack about to start runs; null, with a line in the log, when updates cannot be offered for it. */
async function firstBaseline(repo: string): Promise<Baseline | null> {
	try {
		const checkout = checkoutOf(repo);
		checkout.clear();
		const tree = await checkout.snapshot();
		if (!tree) throw new Error('the checkout is in the middle of a merge');
		// uvicorn has to find the folder, and a marker left by a crash must not count.
		mkdirSync(RELOAD_DIR, { recursive: true });
		clearMarker();
		return { tree, desktop: tree };
	} catch (error) {
		logLine(`Updates are off for this run: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}

function createUpdates(repo: string, origin: string, baseline: Baseline): Updates {
	return new Updates(baseline, {
		checkout: checkoutOf(repo),
		build: async () => {
			const code = await runBuild(buildUpdateCommand(repo), new AbortController().signal);
			return code === 0;
		},
		prepare: () => prepareRefresh(origin),
		swap: () => swapBuild(repo),
		refresh: (keepModel) => refreshBackend(origin, keepModel),
		stopModel: async () => {
			const llama = readOwned()?.llama;
			await stopLlama(llama);
			// Gone before the next backend looks, or it would take it back.
			for (let i = 0; i < 40 && recordedLlamaPids(llama, readProcStat).length > 0; i++) await sleep(250);
		},
		restart: () => {
			relaunching = true;
			// The same launch again, its --server-url and LLLM_SERVER_URL included, with nothing to ask.
			process.env[SKIP_START_OPTIONS] = '1';
			app.relaunch({ args: process.argv.slice(1) });
			void shutdown();
		},
		changed: () => {
			for (const win of appWindows()) win.webContents.send('updates:state', updateStateFor(win.webContents.id));
		},
		applied: (next) => {
			const record = readOwned();
			if (record && record.pgid === owned?.pgid) writeOwned({ ...record, baseline: next });
		},
		log: logLine
	});
}

const appWindows = () => BrowserWindow.getAllWindows().filter((win) => win !== statusWindow && !win.isDestroyed());

function updateStateFor(contentsId: number): UpdateState {
	const state = updates?.state ?? NO_UPDATE;
	if (state.status === 'none') return outdated.has(contentsId) ? { ...NO_UPDATE, status: 'updated' } : state;
	return { ...state, otherWindows: appWindows().length > 1 };
}

function startLooking(): void {
	if (!updates || lookTimer) return;
	let looks = 0;
	const look = () => void updates?.look(looks++ % FETCH_EVERY === 0);
	look();
	lookTimer = setInterval(look, LOOK_MS);
	lookTimer.unref();
}

function stopLooking(): void {
	if (lookTimer) clearInterval(lookTimer);
	lookTimer = null;
}

/** Which process the backend about to be replaced is; null when none is left. */
let replacing: string | null = null;

/**
 * Learns that, before anything is replaced: a busy backend that does not
 * answer in time would otherwise pass for its own successor at its next
 * answer. Gives why it cannot be replaced now, or null.
 */
async function prepareRefresh(origin: string): Promise<string | null> {
	const ended = owned ? watchBackend(owned.pgid) : () => true;
	replacing = await bootId(origin);
	for (let tries = 0; replacing === null && !backendLost && !ended() && tries < BOOT_ID_TRIES; tries++) {
		await sleep(500);
		replacing = await bootId(origin);
	}
	return replacing === null && !backendLost && !ended()
		? 'The server is too busy to be updated now. Try again in a moment.'
		: null;
}

/** Replaces the backend process while make and the services stay up. */
async function refreshBackend(origin: string, keepModel: boolean): Promise<RefreshFailure | null> {
	const pgid = owned?.pgid;
	if (!pgid) return { reason: 'The server is no longer running.', down: true };
	// So a backend that does not come back leaves the model it served known here.
	await learnLlama();
	const ended = watchBackend(pgid);
	const began = Date.now();
	let answered: string | null = null;
	if (keepModel) writeFileSync(REFRESH_MARKER, '');
	else clearMarker();
	// Once: a change while the old process stops would restart the new one again.
	writeFileSync(RELOAD_TRIGGER, `# Rewritten to replace the backend process: ${new Date().toISOString()}\n`);
	try {
		await waitUntilReady(
			{
				ready: async () => {
					answered = await bootId(origin);
					return answered !== null && answered !== replacing && (await probe(`${origin}/ready`)) === 200;
				},
				cancelled: () => false,
				stopped: () => {
					if (!groupAlive(pgid)) return 'The server stopped during the update.';
					if (ended()) return 'The server did not start with the update. The log shows why.';
					return answered !== null && answered === replacing && Date.now() - began > REFRESH_BEGIN_MS
						? NOT_REPLACED
						: null;
				},
				activity: () => statSync(LOG_FILE, { throwIfNoEntry: false })?.size,
				sleep,
				now: Date.now
			},
			origin
		);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		// The old one goes on; a marker it still comes to use later is still the right one.
		if (reason === NOT_REPLACED) return { reason, down: false };
		backendLost = true;
		return { reason, down: true };
	}
	backendLost = false;
	void learnLlama();
	return null;
}

/** A call over window.lllmDesktop, from the server's own page only. */
function fromApp<A extends unknown[], R>(handler: (contents: WebContents, ...args: A) => R) {
	return (event: IpcMainInvokeEvent, ...args: A): R => {
		const frame = event.senderFrame;
		if (!isAppPage(frame && { origin: frame.origin, top: frame.parent === null }, appOrigin))
			throw new Error('refused');
		return handler(event.sender, ...args);
	};
}

function registerUpdateIpc(): void {
	ipcMain.handle(
		'updates:get',
		fromApp((contents) => updateStateFor(contents.id))
	);
	ipcMain.handle(
		'updates:apply',
		fromApp((_contents, offer: unknown) => {
			updates?.apply(Number(offer), () => {
				// Each page reloads itself: only it knows whether that would lose something.
				for (const { webContents } of appWindows()) {
					outdated.add(webContents.id);
					webContents.send('updates:state', updateStateFor(webContents.id));
				}
			});
		})
	);
	ipcMain.handle(
		'updates:dismiss',
		fromApp((contents, offer: unknown) => {
			if (updateStateFor(contents.id).status === 'updated') {
				outdated.delete(contents.id);
				contents.send('updates:state', updateStateFor(contents.id));
			} else updates?.dismiss(Number(offer));
		})
	);
	ipcMain.handle(
		'updates:open-log',
		fromApp(async () => {
			await shell.openPath(LOG_FILE);
		})
	);
}

function forgetOwned(): void {
	owned = null;
	forgetRecord();
}

// --- Stopping ------------------------------------------------------------------

/**
 * Stops what this app started, showing each step, then quits. With nothing
 * owned (attached, remote, or a failed start) it just quits.
 */
async function shutdown(): Promise<void> {
	saveWindowBounds();
	if (phase === 'stopped') {
		app.exit(0);
		return;
	}
	if (phase === 'stopping') return;
	phase = 'stopping';
	startAbort?.abort();
	void updates?.close();
	if (buildChild?.pid) {
		try {
			process.kill(-buildChild.pid, 'SIGTERM');
		} catch {
			// Finished meanwhile.
		}
	}
	if (!owned) {
		// Its one SIGINT is sent: see that stop through, so it can still be forced.
		if (earlierStop) await earlierStop;
		tail?.stop();
		// A start that failed after a restart for an update: the model it was to take back is still there.
		offerableLlama = relaunching ? undefined : takeLeftLlama();
		if (recordedLlamaPids(offerableLlama, readProcStat).length > 0) {
			setProgress(createProgress('shutdown', 'Stopping local-llm', [], Date.now()));
			openStatus('progress');
			dispatch({ type: 'offer-stop-llama' });
			dispatch({ type: 'complete', at: Date.now() });
			phase = 'stopped';
			return;
		}
		app.exit(0);
		return;
	}

	setProgress(createProgress('shutdown', 'Stopping local-llm', SHUTDOWN, Date.now()));
	openStatus('progress');
	dispatch({
		type: 'begin',
		step: 'window',
		at: Date.now(),
		detail: updates?.busy ? 'waiting for the update to finish restarting the server' : undefined
	});
	// A backend being replaced is already stopping: a signal now would reach it as a
	// second one, or its successor before it can stop anything. Not waited for forever.
	if (updates) await Promise.race([updates.close(), sleep(UPDATE_QUIT_MS)]);
	stopLooking();
	// destroy() fires no unload events, so each page first goes to a blank one:
	// its pagehide then sends the saves still in their autosave pause (#803).
	// A page that takes longer than 2 s is not waited for.
	const pages = BrowserWindow.getAllWindows().filter((win) => win !== statusWindow);
	await Promise.race([Promise.all(pages.map((win) => win.loadURL('about:blank').catch(() => {}))), sleep(2000)]);
	// Destroyed, not hidden: a hidden window keeps its streams (the Serve
	// log, Tests and Tune progress) open, which holds uvicorn's shutdown up.
	for (const win of pages) {
		if (!win.isDestroyed()) win.destroy();
	}
	dispatch({ type: 'begin', step: 'requests', at: Date.now() });
	if (!tail) followLog(true);

	const repo = config.repoPath;
	const env = childEnv(process.env);
	// While the backend still answers, so a model served since the last poll is recorded too (#434).
	if (llamaPoll) clearInterval(llamaPoll);
	llamaPoll = null;
	await learnLlama();
	const record = readOwned();
	// What a forced stop may offer, kept past forgetOwned() (#434).
	offerableLlama = record?.llama ?? takeLeftLlama();
	clearMarker();
	if (record?.pgid === owned.pgid) markStopping(record);
	const stopDeps: Parameters<typeof stopGroup>[1] = {
		kill: process.kill,
		sleep,
		now: Date.now,
		composeDown: () => runInShell(composeDownCommand(repo), env, 60_000),
		leftoverLlama: async () => recordedLlamaPids(offerableLlama, readProcStat),
		onTimeout: () => {
			const running = progress.steps.find((s) => s.state === 'running');
			if (running) dispatch({ type: 'timeout', step: running.id, at: Date.now() });
			dispatch({
				type: 'begin',
				step: 'force',
				at: Date.now(),
				detail: 'killing the process group, then docker compose down'
			});
		}
	};
	const result = await stopGroup(owned.pgid, stopDeps, { interrupt: !owned.interrupted });
	// Normally its backend stopped it. One whose backend failed, or was replaced only half way,
	// is offered here, as after a forced stop; a restart leaves it for the next backend to take back.
	const orphaned = recordedLlamaPids(offerableLlama, readProcStat);
	if (relaunching && offerableLlama && orphaned.length > 0) keepLeftLlama(offerableLlama);
	const llamaLeft = result.forced ? result.llama : relaunching ? [] : orphaned;
	tail?.stop();
	forgetOwned();
	// compose down ran (make's trap, or the forced path itself), but nothing says
	// whether it worked, so compose is asked what is left (#435).
	const left = await runningServices(repo, env);
	if (left !== 0) {
		const llama = llamaLeft.length > 0 ? ' A llama-server is still running too.' : '';
		dispatch({
			type: 'fail',
			step: result.forced ? 'force' : 'services',
			message:
				(left === null
					? 'Could not check that the services stopped: docker compose ps failed. '
					: `The services did not stop: ${left} ${left === 1 ? 'container is' : 'containers are'} still there. `) +
				'`docker compose -f infra/docker-compose.yml down` stops them; the log shows why.' +
				llama,
			at: Date.now()
		});
		phase = 'stopped';
		return;
	}
	if (llamaLeft.length > 0) {
		// Its own session keeps it out of the group; offer, don't kill unasked.
		dispatch({ type: 'offer-stop-llama' });
		dispatch({ type: 'complete', at: Date.now() });
		phase = 'stopped';
		return;
	}
	dispatch({ type: 'complete', at: Date.now() });
	await sleep(600);
	app.exit(0);
}

let offerableLlama: LlamaRecord | undefined;

function keepLeftLlama(llama: LlamaRecord): void {
	try {
		writeFileSync(LEFT_LLAMA_FILE, JSON.stringify(llama));
	} catch {
		// Then a next start that fails cannot offer to stop it.
	}
}

function takeLeftLlama(): LlamaRecord | undefined {
	try {
		const { pid, startTicks } = JSON.parse(readFileSync(LEFT_LLAMA_FILE, 'utf8'));
		rmSync(LEFT_LLAMA_FILE, { force: true });
		return Number.isInteger(pid) && pid > 1 && typeof startTicks === 'string' ? { pid, startTicks } : undefined;
	} catch {
		return undefined;
	}
}

/** Stops the llama-server this stack served, if it is still that same process (#434); no other. */
async function stopLlama(llama: LlamaRecord | undefined): Promise<void> {
	for (const pid of recordedLlamaPids(llama, readProcStat)) {
		try {
			process.kill(pid, 'SIGTERM');
		} catch {
			// Gone already.
		}
	}
}

// --- Settings and the dialog's actions -------------------------------------------

/** Only the bundled status page may call these; the app window has no access. */
/** Compared as paths, so a space in the install directory (/opt/Local LLM) can't be encoded two ways. */
function isStatusPage(url: string | undefined): boolean {
	try {
		return url !== undefined && fileURLToPath(url) === STATUS_HTML;
	} catch {
		return false;
	}
}

function fromStatus<A extends unknown[], R>(handler: (...args: A) => R) {
	return (event: IpcMainInvokeEvent, ...args: A): R => {
		if (event.sender.id !== statusWindow?.webContents.id || !isStatusPage(event.senderFrame?.url)) {
			throw new Error('refused');
		}
		return handler(...args);
	};
}

interface SettingsInput extends StartOptions {
	serverUrl: string;
	repoPath: string;
}

function saveSettings(input: SettingsInput): { error?: string; restart?: boolean; replaced?: ServerOverride } {
	const serverUrl = normalizeServerUrl(String(input.serverUrl ?? ''));
	if (!serverUrl) return { error: 'The server URL must be an http:// or https:// address.' };
	const repoPath = String(input.repoPath ?? '').trim();
	if (isLocalOrigin(serverUrl) && !isRepoRoot(repoPath)) {
		return { error: `${repoPath || 'That folder'} is not a local-llm checkout (no Makefile and apps/server).` };
	}
	try {
		updateConfig(CONFIG_FILE, { serverUrl, repoPath, ...startOptions(input) }, true);
	} catch (error) {
		// Shown in the dialog, which otherwise would say nothing (#426).
		return { error: `Could not save the settings: ${error instanceof Error ? error.message : String(error)}` };
	}
	// What the user saved is what Retry starts with, not the override (#424).
	const replaced = activeOverride() ?? undefined;
	overrideReplaced = true;
	launchOptions = {};
	optionsProblem = undefined;
	return { restart: phase === 'running', replaced };
}

function registerIpc(): void {
	ipcMain.handle(
		'status:ready',
		fromStatus(() => ({
			progress,
			view: statusView,
			verbose: config.verboseBoot === true,
			autoUpdate: config.autoUpdate === true
		}))
	);
	ipcMain.handle(
		'status:get-settings',
		fromStatus(() => {
			const stored = storedConfig();
			return {
				serverUrl: stored.serverUrl,
				repoPath: stored.repoPath,
				autoUpdate: stored.autoUpdate === true,
				verboseBoot: stored.verboseBoot === true,
				showStartOptions: stored.showStartOptions !== false,
				running: phase === 'running',
				override: activeOverride(),
				// What the field cannot show: a stored URL set aside for the default (#437).
				problem: configProblem(storedText())
			};
		})
	);
	ipcMain.handle(
		'status:save-settings',
		fromStatus((input: SettingsInput) => saveSettings(input))
	);
	ipcMain.handle(
		'status:start',
		fromStatus((input: StartOptions) => startFromOptions(input))
	);
	ipcMain.handle(
		'status:browse-repo',
		fromStatus(async () => {
			if (!statusWindow) return null;
			const result = await dialog.showOpenDialog(statusWindow, {
				title: 'The local-llm checkout',
				defaultPath: storedConfig().repoPath,
				properties: ['openDirectory']
			});
			return result.canceled ? null : (result.filePaths[0] ?? null);
		})
	);
	ipcMain.handle(
		'status:action',
		fromStatus(async (name: string) => {
			switch (name) {
				case 'cancel':
				case 'quit':
					return shutdown();
				case 'retry':
					// Offered only after a failed start; never during or after a stop.
					if (phase !== 'failed') return;
					statusView = 'progress';
					return startup();
				case 'open-log':
					return shell.openPath(LOG_FILE);
				case 'stop-llama':
					await stopLlama(offerableLlama);
					return app.exit(0);
				case 'restart':
					// Another launch, which --server-url and LLLM_SERVER_URL were not for (#424).
					delete process.env.LLLM_SERVER_URL;
					process.env[SKIP_START_OPTIONS] = '1';
					relaunching = true;
					app.relaunch({ args: relaunchArgs(process.argv) });
					// shutdown() saves the window size, and with nothing owned just quits.
					return shutdown();
				case 'close-settings':
					if (phase === 'running') statusWindow?.destroy();
					else statusView = 'progress';
					return;
			}
		})
	);
}

// --- What the windows may do -----------------------------------------------------

function applyPolicy(): void {
	app.on('web-contents-created', (_event, contents) => {
		const isStatus = () => statusWindow?.webContents.id === contents.id;
		// A window loaded anew shows the interface as it is now.
		contents.on('did-navigate', () => outdated.delete(contents.id));
		contents.on('will-navigate', (event, url) => {
			if (isStatus()) {
				if (!isStatusPage(url)) event.preventDefault();
				return;
			}
			const decision = classifyOpen(url, appOrigin);
			if (decision === 'in-app') return;
			event.preventDefault();
			if (decision === 'external') void shell.openExternal(url);
		});
		contents.setWindowOpenHandler(({ url }) => {
			const decision = isStatus() ? 'deny' : classifyOpen(url, appOrigin);
			if (decision === 'in-app') {
				return {
					action: 'allow',
					overrideBrowserWindowOptions: { icon: ICON, autoHideMenuBar: true, webPreferences: appWebPreferences() }
				};
			}
			if (decision === 'external') void shell.openExternal(url);
			return { action: 'deny' };
		});
		// Sub-frames: a sandbox output's HTML frame may not navigate itself away (policy.ts). If reading the
		// frames throws (one already disposed, say), the navigation is refused: this check fails closed.
		contents.on('will-frame-navigate', (details) => {
			try {
				if (details.isMainFrame) return;
				const frameUrl = details.frame?.url ?? '';
				if (!isAllowedFrameNavigation(frameUrl, details.url, details.initiator?.origin ?? null, appOrigin))
					details.preventDefault();
			} catch {
				details.preventDefault();
			}
		});
		contents.on('will-attach-webview', (event) => event.preventDefault());
	});

	session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
		callback(
			isAllowedPermission(
				permission,
				details.requestingUrl,
				appOrigin,
				'mediaTypes' in details ? (details.mediaTypes ?? []) : []
			)
		)
	);
	session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
		isAllowedPermission(
			permission,
			requestingOrigin,
			appOrigin,
			'mediaType' in details && details.mediaType ? [details.mediaType] : []
		)
	);
}

/** The build's commit, recorded by scripts/build-info.mjs; absent in an older build. */
function buildCommit(): string | undefined {
	try {
		return JSON.parse(readFileSync(join(__dirname, 'build-info.json'), 'utf8')).commit;
	} catch {
		return undefined;
	}
}

function showAbout(): void {
	const lines = [
		`Version ${app.getVersion()}`,
		`Build ${buildCommit() ?? 'not recorded'}`,
		`Electron ${process.versions.electron ?? 'unknown'}`,
		`Server ${config.serverUrl}`
	];
	const parent = mainWindow ?? statusWindow;
	const options = { type: 'info' as const, title: 'About local-llm', message: 'local-llm', detail: lines.join('\n') };
	void (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
}

function buildMenu(): void {
	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			{
				label: 'File',
				submenu: [
					{ label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => openStatus('settings') },
					{ type: 'separator' },
					{ role: 'quit' }
				]
			},
			{ role: 'editMenu' },
			{
				label: 'View',
				// Zoom stays: with the menu bar hidden, an accelerator works only while its item exists.
				submenu: [
					{ role: 'resetZoom' },
					{ role: 'zoomIn' },
					{ role: 'zoomOut' },
					{ type: 'separator' },
					{ role: 'togglefullscreen' },
					{ type: 'separator' },
					{
						label: 'Developer',
						submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }]
					}
				]
			},
			{ role: 'windowMenu' },
			{ label: 'Help', submenu: [{ label: 'About local-llm', click: showAbout }] }
		])
	);
}

// --- Lifecycle -------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
	app.exit(0);
} else {
	app.on('second-instance', () => {
		const win = mainWindow ?? statusWindow;
		if (!win) return;
		if (win.isMinimized()) win.restore();
		win.show();
		win.focus();
	});

	// Every way of quitting (the menu, Ctrl+Q, the session ending, Ctrl-C on
	// `make desktop`) goes through shutdown(), so an owned stack is stopped.
	app.on('before-quit', (event) => {
		if ((owned || earlierStop) && phase !== 'stopping') {
			event.preventDefault();
			void shutdown();
		}
	});
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
		process.on(signal, () => void shutdown());
	}
	app.on('window-all-closed', () => {
		if (phase !== 'stopping') void shutdown();
	});

	void app.whenReady().then(() => {
		registerIpc();
		registerUpdateIpc();
		applyPolicy();
		buildMenu();
		begin();
	});
}
