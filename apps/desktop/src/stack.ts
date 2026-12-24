// Starting, finding and stopping the local stack. The app runs the root
// Makefile's own `make backend`, which already brings the Compose services up
// and back down around uvicorn; this module decides whether to run it at
// all, runs it in its own process group, and stops that group the way Ctrl-C
// would. The decisions and the stop sequence are pure or take their effects
// as arguments, so they are unit-tested without spawning anything.

import { type ChildProcess, execFile, spawn } from 'node:child_process';
import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync
} from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Baseline } from './updates';

export const DEV_SERVER_URL = 'http://localhost:5174';

/**
 * Where `make frontend`'s dev server says which checkout it serves
 * (apps/web/astro.config.mjs). Anything else on :5174, such as another
 * project's Vite server moved up from a taken :5173, answers it otherwise.
 */
export const DEV_SERVER_IDENTITY_PATH = '/__lllm/dev-server';

/** The `make frontend` dev server proxies to this port and no other. */
export const DEV_SERVER_BACKEND_PORT = 4000;

// The graceful-shutdown timeout bounds how long uvicorn waits on open
// requests (a page streaming a log never finishes one); without it the
// lifespan teardown that stops the served model would never run.
export const GRACEFUL_SHUTDOWN_SECONDS = 10;

// 10 s of graceful timeout, up to 10 s for running chat replies to save, up
// to 15 s for ServeProcess.stop() (three 5 s graces), 20 s each for a tune
// sweep and a Tests job, compose down, margin.
export const STOP_BUDGET_MS = 90_000;

export type Mode = 'remote' | 'attach' | 'adopt' | 'own' | 'refuse';

/** What holds the stack's place although nothing answers `/health` (#422). */
export type Held = 'port' | 'services';

export interface StartPlan {
	mode: Mode;
	/** What the main window loads. */
	loadUrl: string;
	/** Build apps/web before starting the backend. */
	buildUi: boolean;
	/** Why it refuses to start a backend; set only with mode 'refuse'. */
	held?: Held;
}

/** How long a backend may go without progress before the wait gives up (#797). */
export const READY_TIMEOUT_MS = 300_000;

export interface ReadyWait {
	ready: () => Promise<boolean>;
	/** True once the launch was cancelled; the wait then gives up quietly. */
	cancelled: () => boolean;
	/** Why the backend will never be ready, or null while it still may be. */
	stopped: () => string | null;
	sleep: (ms: number) => Promise<void>;
	now: () => number;
	/**
	 * A value that changes whenever the stack shows progress (the log grows).
	 * Each change restarts the deadline; without it the deadline is flat.
	 */
	activity?: () => unknown;
	timeoutMs?: number;
}

/**
 * Polls until the backend is ready. Gives false when cancelled, true when
 * ready, and throws with the reason when it stopped or `timeoutMs` passed
 * without progress.
 */
export async function waitUntilReady(wait: ReadyWait, origin: string): Promise<boolean> {
	const limit = wait.timeoutMs ?? READY_TIMEOUT_MS;
	let deadline = wait.now() + limit;
	let seen = wait.activity?.();
	for (;;) {
		if (wait.cancelled()) return false;
		const reason = wait.stopped();
		if (reason) throw new Error(reason);
		if (await wait.ready()) return true;
		const current = wait.activity?.();
		if (current !== seen) {
			seen = current;
			deadline = wait.now() + limit;
		}
		if (wait.now() >= deadline) {
			const minutes = limit / 60_000;
			throw new Error(
				wait.activity
					? `Nothing has happened for ${minutes} minutes at ${origin}. The log shows why.`
					: `Nothing was ready at ${origin} after ${minutes} minutes.`
			);
		}
		await wait.sleep(500);
	}
}

export interface StartInput {
	origin: string;
	local: boolean;
	backendUp: boolean;
	devServerUp: boolean;
	/** owned.json names a `make backend` this app started for this address and checkout, still running. */
	adoptable: boolean;
	uiStale: boolean;
	port: number;
	/**
	 * Something accepts connections on the port, or the compose project runs,
	 * though `/health` did not answer (#422); absent when nothing does.
	 */
	held?: Held;
}

/**
 * - **remote**: connect only, start nothing.
 * - **adopt**: a stack this app started before it crashed; stop it on close.
 * - **attach**: started elsewhere (a terminal); never restarted, rebuilt or stopped.
 * - **refuse**: something holds the port or runs the services but does not
 *   answer (a `make backend` starting or reloading, say); start nothing
 *   beside it, and say so (#422).
 * - **own**: nothing running (the connection refused, the services down); start it, and stop it on close.
 *
 * A running dev server is used in place of the built UI, and makes a build pointless.
 */
export function decideStart(input: StartInput): StartPlan {
	if (!input.local) return { mode: 'remote', loadUrl: input.origin, buildUi: false };
	const useDevServer = input.devServerUp && input.port === DEV_SERVER_BACKEND_PORT;
	const loadUrl = useDevServer ? DEV_SERVER_URL : input.origin;
	if (input.adoptable) return { mode: 'adopt', loadUrl, buildUi: false };
	if (input.backendUp) return { mode: 'attach', loadUrl, buildUi: false };
	if (input.held) return { mode: 'refuse', loadUrl, buildUi: false, held: input.held };
	return { mode: 'own', loadUrl, buildUi: input.uiStale && !useDevServer };
}

/** What a launch that refuses to start a second backend says (#422). */
export function refuseMessage(held: Held, origin: string, port: number, repo: string): string {
	const found =
		held === 'port'
			? `Port ${port} is in use, but nothing answered at ${origin}/health. ` +
				'A make backend may still be starting or reloading there, or another program holds the port.'
			: `The local-llm services (Postgres, Redis, SearXNG and the sandbox mirror) are already running, but nothing answers at ${origin}. ` +
				'A make backend may still be starting in a terminal, or an earlier one left them running.';
	const stop =
		held === 'services'
			? ` \`docker compose -f ${join(repo, 'infra', 'docker-compose.yml')} down\` stops the services.`
			: '';
	return `${found} The app does not start a second backend beside it: wait for it and retry, or stop it first and retry.${stop}`;
}

/** apps/web inputs whose change means `dist/` is out of date; tsconfig.json holds the path aliases (#429). */
export const UI_SOURCES = ['src', 'public', 'package.json', 'bun.lock', 'astro.config.mjs', 'tsconfig.json'];

export function uiBuildIsStale(builtAt: number | null, newestSource: number): boolean {
	return builtAt === null || newestSource > builtAt;
}

/**
 * The newest modification time among these files and everything under these
 * directories, the directories included: a rename or a deletion changes only
 * the directory it happened in, as the files left keep their times (#429).
 */
export async function newestMtime(paths: string[]): Promise<number> {
	let newest = 0;
	for (const path of paths) {
		let info: Awaited<ReturnType<typeof stat>>;
		try {
			info = await stat(path);
		} catch {
			continue;
		}
		newest = Math.max(newest, info.mtimeMs);
		if (!info.isDirectory()) continue;
		for (const entry of await readdir(path, { recursive: true, withFileTypes: true })) {
			if (!entry.isFile() && !entry.isDirectory()) continue;
			try {
				newest = Math.max(newest, (await stat(join(entry.parentPath, entry.name))).mtimeMs);
			} catch {
				// Deleted while walking.
			}
		}
	}
	return newest;
}

export async function isUiStale(webDir: string): Promise<boolean> {
	let builtAt: number | null = null;
	try {
		builtAt = statSync(join(webDir, 'dist', 'index.html')).mtimeMs;
	} catch {
		// Never built.
	}
	return uiBuildIsStale(builtAt, await newestMtime(UI_SOURCES.map((p) => join(webDir, p))));
}

// --- Crash recovery: owned.json and /proc ---------------------------------

export interface OwnedRecord {
	pgid: number;
	startTicks: string;
	/** The server address and checkout it was started for; absent in a record written before #431. */
	origin?: string;
	repo?: string;
	/**
	 * Written before its one SIGINT (#649): a launch that finds it after a crash
	 * waits for the group to go, forcing it past the budget, and never signals it again.
	 */
	stopping?: true;
	/**
	 * The llama-server this stack's backend served, learned from its own
	 * `/check` while the stack ran (#434); the one a forced stop may offer to stop.
	 */
	llama?: LlamaRecord;
	/** What it runs, when it was started so that an update can be applied in place (updates.ts). */
	baseline?: Baseline;
}

/** A process by pid and start time, so a reused pid is not mistaken for it. */
export interface LlamaRecord {
	pid: number;
	startTicks: string;
}

export interface ProcStat {
	comm: string;
	startTicks: string;
}

/** `comm` and `starttime` (field 22) from /proc/<pid>/stat; comm may hold spaces and parentheses. */
export function parseProcStat(text: string): ProcStat | null {
	const open = text.indexOf('(');
	const close = text.lastIndexOf(')');
	if (open < 0 || close < open) return null;
	const rest = text
		.slice(close + 2)
		.trim()
		.split(/\s+/);
	// rest[0] is field 3 (state), so field 22 is rest[19].
	const startTicks = rest[19];
	return startTicks ? { comm: text.slice(open + 1, close), startTicks } : null;
}

export function readProcStat(pid: number): ProcStat | null {
	try {
		return parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
	} catch {
		return null;
	}
}

/**
 * The recorded group leader is still the same `make` (same start time, so a
 * reused pid doesn't count): this app started that stack before it crashed.
 */
export function isAdoptable(record: OwnedRecord | null, stat_: (pid: number) => ProcStat | null): boolean {
	if (!record) return false;
	const now = stat_(record.pgid);
	return now?.comm === 'make' && now.startTicks === record.startTicks;
}

export function parseOwned(text: string | null): OwnedRecord | null {
	try {
		const raw = JSON.parse(text ?? '');
		if (!(Number.isInteger(raw?.pgid) && raw.pgid > 1 && typeof raw.startTicks === 'string')) return null;
		const record: OwnedRecord = { pgid: raw.pgid, startTicks: raw.startTicks };
		if (typeof raw.origin === 'string') record.origin = raw.origin;
		if (typeof raw.repo === 'string') record.repo = raw.repo;
		if (raw.stopping === true) record.stopping = true;
		if (Number.isInteger(raw.llama?.pid) && raw.llama.pid > 1 && typeof raw.llama.startTicks === 'string') {
			record.llama = { pid: raw.llama.pid, startTicks: raw.llama.startTicks };
		}
		if (typeof raw.baseline?.tree === 'string' && typeof raw.baseline.desktop === 'string') {
			record.baseline = { tree: raw.baseline.tree, desktop: raw.baseline.desktop };
		}
		return record;
	} catch {
		return null;
	}
}

/**
 * What a launch does with the stack owned.json names, `running` saying it is
 * still the same `make` (#431). It is adopted only when it was started for
 * this server address and checkout. Otherwise it is stopped: adopted, it
 * would be waited on at the wrong address, and a launch that starts nothing
 * (a remote server) would leave it running. A record from before #431 names
 * neither, so its stack is stopped too, and so is one already being stopped
 * (#649): adopted, it would be sent a second SIGINT on close.
 *
 * localhost and 127.0.0.1 count as one address (#649); [::1] does not, since
 * `make backend` listens on 127.0.0.1 by default.
 */
export function ownedAction(
	record: OwnedRecord | null,
	running: boolean,
	origin: string,
	repo: string,
	local: boolean
): 'adopt' | 'stop' | 'none' {
	if (!record || !running) return 'none';
	const same =
		record.origin !== undefined &&
		sameAddress(record.origin, origin) &&
		record.repo !== undefined &&
		resolve(record.repo) === resolve(repo);
	return local && same && !record.stopping ? 'adopt' : 'stop';
}

function sameAddress(a: string, b: string): boolean {
	const loopback = (origin: string) => {
		const url = new URL(origin);
		if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
		return url.origin;
	};
	try {
		return loopback(a) === loopback(b);
	} catch {
		return false;
	}
}

// --- Commands ----------------------------------------------------------------

/** POSIX single quoting (also valid in fish). */
export function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Run through the user's login shell, so PATH (uv, bun, node, docker) is what
 * a terminal has: an app started from the launcher gets a minimal one.
 */
export function loginShell(env: NodeJS.ProcessEnv): string {
	return env.SHELL || '/bin/bash';
}

/**
 * With `reloadDir`, uvicorn runs its reloader on that folder alone, so writing
 * a `.py` file there replaces the backend process while make and the services
 * stay up (updates.ts). It has to exist already: uvicorn would watch its
 * working directory in place of a missing one.
 */
export function makeBackendCommand(repo: string, port: number, reloadDir?: string): string {
	// make expands the value into its recipe, so the path is quoted for that shell and its $ kept from make.
	const reload = reloadDir ? `--reload --reload-dir ${shellQuote(reloadDir).replaceAll('$', '$$$$')} ` : '';
	// exec: make becomes the group leader, which owned.json records.
	return [
		'exec make -C',
		shellQuote(repo),
		'backend',
		shellQuote(`LLLM_UVICORN_FLAGS=${reload}--timeout-graceful-shutdown ${GRACEFUL_SHUTDOWN_SECONDS}`),
		`LLLM_BACKEND_PORT=${port}`
	].join(' ');
}

export function buildUiCommand(repo: string): string {
	return `cd ${shellQuote(join(repo, 'apps', 'web'))} && bun install --frozen-lockfile && bun run build`;
}

/**
 * Builds the interface into `outDir` instead of the one in use. A relative
 * path, from apps/web, where node_modules is ignored by git and on the same disk.
 */
export const UPDATE_BUILD = join('node_modules', '.cache', 'lllm-update');

export function buildUpdateCommand(repo: string): string {
	return `${buildUiCommand(repo)} --outDir ${shellQuote(join(UPDATE_BUILD, 'new'))}`;
}

/** Puts an update's build in place of the interface in use; gives what puts the one before back, as a failure here does itself. */
export function swapBuild(repo: string): () => void {
	const web = join(repo, 'apps', 'web');
	const [dist, next, old] = [join(web, 'dist'), join(web, UPDATE_BUILD, 'new'), join(web, UPDATE_BUILD, 'old')];
	if (!existsSync(join(next, 'index.html'))) throw new Error('The build left no interface to put in place.');
	rmSync(old, { recursive: true, force: true });
	if (existsSync(dist)) renameSync(dist, old);
	try {
		renameSync(next, dist);
	} catch (error) {
		if (existsSync(old)) renameSync(old, dist);
		throw error;
	}
	return () => {
		if (!existsSync(old)) return;
		rmSync(dist, { recursive: true, force: true });
		renameSync(old, dist);
	};
}

export function composeDownCommand(repo: string): string {
	return `docker compose -f ${shellQuote(join(repo, 'infra', 'docker-compose.yml'))} down`;
}

/** The environment for everything the app starts: its own, minus what Electron put there for itself. */
export function childEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const { ELECTRON_RUN_AS_NODE: _, ...rest } = env;
	return { ...rest, ...extra };
}

/**
 * Starts `command` in a login shell as the leader of a new process group,
 * writing straight to the log file rather than through a pipe: if the app
 * dies, the stack keeps running (and can be adopted) instead of dying of
 * SIGPIPE on its next log line.
 */
export function spawnInGroup(command: string, logFile: string, env: NodeJS.ProcessEnv): ChildProcess {
	const fd = openSync(logFile, 'a');
	try {
		return spawn(loginShell(env), ['-lc', command], { detached: true, stdio: ['ignore', fd, fd], env });
	} finally {
		closeSync(fd);
	}
}

/**
 * This checkout's compose containers, in any state, one id a line. `down` removes
 * them, so any left (running, restarting or stopped) means it did not finish.
 */
export function composeRunningCommand(repo: string): string {
	return `docker compose -f ${shellQuote(join(repo, 'infra', 'docker-compose.yml'))} ps -a -q`;
}

/**
 * How many container ids `ps -q` listed; null when compose could not be asked. Only
 * id lines count: the login shell it runs in may print a profile's greeting too.
 */
export function countRunning(output: string | null): number | null {
	if (output === null) return null;
	return output.split('\n').filter((line) => /^[0-9a-f]{12,64}$/.test(line.trim())).length;
}

function countContainers(command: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<number | null> {
	return new Promise((resolve) => {
		execFile(loginShell(env), ['-lc', command], { env, timeout: timeoutMs }, (error, stdout) =>
			resolve(countRunning(error ? null : String(stdout)))
		);
	});
}

/**
 * How many of the stack's containers still run after a stop (#435). make's EXIT
 * trap runs compose down, but make's own exit status cannot say whether that
 * worked (it was interrupted either way), so compose is asked directly.
 */
export function runningServices(repo: string, env: NodeJS.ProcessEnv, timeoutMs = 15_000): Promise<number | null> {
	return countContainers(composeRunningCommand(repo), env, timeoutMs);
}

/** This checkout's compose containers that are running (no `-a`: a stopped one is not), one id a line. */
export function composeUpCommand(repo: string): string {
	return `docker compose -f ${shellQuote(join(repo, 'infra', 'docker-compose.yml'))} ps -q`;
}

/**
 * How many of the stack's containers run before a launch starts one (#422): a
 * `make backend` brings them up before its backend listens. Null when compose
 * could not be asked, which does not stop a launch; `make backend` then says why.
 */
export function servicesUp(repo: string, env: NodeJS.ProcessEnv, timeoutMs = 5000): Promise<number | null> {
	return countContainers(composeUpCommand(repo), env, timeoutMs);
}

/**
 * Whether anything holds a TCP port (#422): 'refused' when the connection is
 * refused, so nothing listens there; 'held' when it is accepted (a backend
 * starting, reloading or too busy to answer, or another program) or does not
 * settle in time. The kernel accepts on a listening socket even while the
 * process behind it does not answer, which a `/health` probe cannot tell
 * from nothing.
 */
export function portState(host: string, port: number, timeoutMs = 1500): Promise<'refused' | 'held'> {
	return new Promise((resolve) => {
		const socket = connect({ host, port });
		const settle = (state: 'refused' | 'held') => {
			socket.destroy();
			resolve(state);
		};
		socket.setTimeout(timeoutMs, () => settle('held'));
		socket.once('connect', () => settle('held'));
		socket.once('error', (error: NodeJS.ErrnoException) => settle(error.code === 'ECONNREFUSED' ? 'refused' : 'held'));
	});
}

export function runInShell(command: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<void> {
	return new Promise((resolve) => {
		execFile(loginShell(env), ['-lc', command], { env, timeout: timeoutMs }, () => resolve());
	});
}

/**
 * The one pid in `ss -ltnp` output; null when none is listed, or when several
 * processes listen on the port (the served server and another, say), so that
 * nothing unrelated is ever recorded.
 */
export function parseListenerPid(output: string): number | null {
	const pids = new Set([...output.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1])));
	return pids.size === 1 ? ([...pids][0] ?? null) : null;
}

/** The pid of the process listening on a TCP port, or null when none can be seen. */
export function listenerPid(port: number): Promise<number | null> {
	return new Promise((resolve) => {
		execFile('ss', ['-H', '-ltnp', `sport = :${port}`], { timeout: 3000 }, (_error, stdout) =>
			resolve(parseListenerPid(String(stdout ?? '')))
		);
	});
}

export interface ServedLlamaDeps {
	/** The backend's `/check`: the served server's port when one runs, else null. */
	check: () => Promise<{ running: boolean; port: number } | null>;
	listener: (port: number) => Promise<number | null>;
	stat: (pid: number) => ProcStat | null;
}

/**
 * The llama-server this stack's backend serves (#434): `/check` names its port
 * while it runs, and the process listening there, if it is a llama-server, is
 * recorded with its start time. Null when none runs or it cannot be told.
 */
export async function servedLlama(deps: ServedLlamaDeps): Promise<LlamaRecord | null> {
	const served = await deps.check();
	if (!served?.running) return null;
	const pid = await deps.listener(served.port);
	if (pid === null) return null;
	const now = deps.stat(pid);
	return now?.comm === 'llama-server' ? { pid, startTicks: now.startTicks } : null;
}

/** The recorded llama-server's pid while it is still that same process (same start time); none otherwise. */
export function recordedLlamaPids(llama: LlamaRecord | undefined, stat_: (pid: number) => ProcStat | null): number[] {
	if (!llama) return [];
	const now = stat_(llama.pid);
	return now?.comm === 'llama-server' && now.startTicks === llama.startTicks ? [llama.pid] : [];
}

// --- Stopping ----------------------------------------------------------------

export type Kill = (pid: number, signal: NodeJS.Signals | 0) => void;

/** Whether any process in the group is left. EPERM still means it exists. */
export function groupAlive(pgid: number, kill: Kill = process.kill): boolean {
	try {
		kill(-pgid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
}

export interface StopDeps {
	kill: Kill;
	sleep: (ms: number) => Promise<void>;
	now: () => number;
	composeDown: () => Promise<void>;
	leftoverLlama: () => Promise<number[]>;
	/** Called once the budget has run out, before anything is forced. */
	onTimeout: () => void;
}

export interface StopResult {
	forced: boolean;
	/** llama-server processes still running after a forced stop. */
	llama: number[];
}

/**
 * Ctrl-C for a process group: one SIGINT, then wait until the whole group is
 * gone (make's EXIT trap runs compose down after uvicorn exits). With
 * `interrupt: false`, for a group an earlier launch already sent its SIGINT
 * (#649), it only waits.
 *
 * **Never a second SIGINT**: uvicorn takes it as "force exit" and skips its
 * lifespan teardown, which is what stops the served model. Past the budget,
 * the group is killed outright, compose is brought down directly, and any
 * llama-server left (it runs in its own session, outside the group) is
 * reported rather than killed unasked: only the one this stack served, as its
 * record names it (#434), never another the user runs.
 */
export async function stopGroup(
	pgid: number,
	deps: StopDeps,
	{ budgetMs = STOP_BUDGET_MS, pollMs = 250, interrupt = true } = {}
): Promise<StopResult> {
	if (interrupt) {
		try {
			deps.kill(-pgid, 'SIGINT');
		} catch {
			// Already gone.
		}
	}
	const started = deps.now();
	while (groupAlive(pgid, deps.kill)) {
		if (deps.now() - started >= budgetMs) {
			deps.onTimeout();
			try {
				deps.kill(-pgid, 'SIGKILL');
			} catch {
				// Gone in the meantime.
			}
			await deps.composeDown();
			return { forced: true, llama: await deps.leftoverLlama() };
		}
		await deps.sleep(pollMs);
	}
	return { forced: false, llama: [] };
}

// --- The backend process under uvicorn's reloader ---------------------------------

export interface ProcInfo {
	pid: number;
	ppid: number;
	pgrp: number;
	state: string;
	argv: string[];
}

/** The live processes of one group, from /proc. */
export function groupProcesses(pgid: number): ProcInfo[] {
	const found: ProcInfo[] = [];
	for (const name of readdirSync('/proc')) {
		if (!/^\d+$/.test(name)) continue;
		try {
			const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
			const [state = '', ppid, pgrp] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
			if (Number(pgrp) !== pgid) continue;
			const argv = readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0');
			found.push({ pid: Number(name), ppid: Number(ppid), pgrp: pgid, state, argv });
		} catch {
			// Gone while looking.
		}
	}
	return found;
}

/**
 * Whether uvicorn's reloader is there but its backend process is not: it
 * failed to start. The reloader then waits for a change, so `make` never
 * exits and only this tells. Multiprocessing's other helper, the resource
 * tracker, is a child too and does not count.
 */
export function backendEnded(processes: ProcInfo[]): boolean {
	const live = processes.filter((p) => p.state !== 'Z');
	const reloader = live.find((p) => p.argv.includes('--reload') && p.argv.includes('uvicorn'));
	if (!reloader) return false;
	return !live.some((p) => p.ppid === reloader.pid && p.argv.some((arg) => arg.includes('spawn_main')));
}

/** backendEnded, once it has held for 3 s: between two backend processes there is none for a moment. */
export function watchBackend(pgid: number, now: () => number = Date.now, processes = groupProcesses): () => boolean {
	let since: number | null = null;
	return () => {
		if (!backendEnded(processes(pgid))) {
			since = null;
			return false;
		}
		since ??= now();
		return now() - since >= 3000;
	};
}

/** The id the backend makes at each start, or null when none answers. */
export async function bootId(origin: string): Promise<string | null> {
	try {
		const id = JSON.parse((await fetchText(`${origin}/api/version`)) ?? 'null')?.boot_id;
		return typeof id === 'string' ? id : null;
	} catch {
		return null;
	}
}

// --- Probing and reading the log -----------------------------------------------

/** The HTTP status of a GET, or null when nothing answered in time. */
export async function probe(url: string, timeoutMs = 1500): Promise<number | null> {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
		await response.body?.cancel();
		return response.status;
	} catch {
		return null;
	}
}

/** The body of a GET that answered 200, or null for any other answer or none in time. */
export async function fetchText(url: string, timeoutMs = 1500): Promise<string | null> {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
		if (response.status !== 200) {
			await response.body?.cancel();
			return null;
		}
		return await response.text();
	} catch {
		return null;
	}
}

/**
 * Whether `body`, the dev server's answer at DEV_SERVER_IDENTITY_PATH, names
 * `webDir` (this checkout's apps/web) as what it serves, so the app never
 * loads another project, or another checkout, in place of its own UI (#432).
 */
export function isOwnDevServer(body: string | null, webDir: string): boolean {
	if (body === null) return false;
	try {
		const identity: unknown = JSON.parse(body);
		if (typeof identity !== 'object' || identity === null) return false;
		const { app, webRoot } = identity as { app?: unknown; webRoot?: unknown };
		if (app !== 'local-llm' || typeof webRoot !== 'string') return false;
		return realpathSync(webRoot) === realpathSync(webDir);
	} catch {
		// Not JSON (another project's page), or a directory that is gone.
		return false;
	}
}

/** Follows a file as it grows and hands over complete lines, like `tail -f`. */
export class LogTail {
	private offset = 0;
	private partial = '';
	// Keeps a multi-byte character split across two reads whole.
	private readonly decoder = new StringDecoder('utf8');
	private timer: NodeJS.Timeout | undefined;

	constructor(
		private readonly file: string,
		private readonly onLine: (line: string) => void
	) {}

	start(fromEnd: boolean): void {
		if (fromEnd) {
			try {
				this.offset = statSync(this.file).size;
			} catch {
				this.offset = 0;
			}
		}
		this.timer = setInterval(() => this.poll(), 200);
	}

	/** Reads what is left, then stops. */
	stop(): void {
		clearInterval(this.timer);
		this.poll();
		if (this.partial) this.onLine(this.partial);
		this.partial = '';
	}

	private poll(): void {
		let fd: number;
		try {
			fd = openSync(this.file, 'r');
		} catch {
			return;
		}
		try {
			const buffer = Buffer.alloc(64 * 1024);
			for (;;) {
				const read = readSync(fd, buffer, 0, buffer.length, this.offset);
				if (read <= 0) break;
				this.offset += read;
				const lines = (this.partial + this.decoder.write(buffer.subarray(0, read))).split('\n');
				this.partial = lines.pop() ?? '';
				for (const line of lines) this.onLine(line);
			}
		} finally {
			closeSync(fd);
		}
	}
}
