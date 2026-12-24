// In-place updates: finding what changed since the running stack was started
// (on GitHub's main, or in the checkout itself), saying what applying it
// takes, and applying it when the page asks. Nothing here applies anything by
// itself. main.ts supplies the parts that touch the stack (Deps), so this is
// tested against real git repositories without Electron.
// docs/guides/desktop.md, "Updates", describes the whole.

import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

// --- What a changed file means ---------------------------------------------------

/** What applying a change takes, weakest first. */
const EFFECTS = ['none', 'desktop', 'page', 'backend', 'restart'] as const;
export type Effect = (typeof EFFECTS)[number];

interface FileImpact {
	effect: Effect;
	/** It is part of the built interface, so apps/web is built again. */
	buildsUi?: true;
	/** It shapes how the model is served, so the served model does not outlive it. */
	stopsModel?: true;
}

const NONE: FileImpact = { effect: 'none' };

/** The folders and files a snapshot compares; nothing outside them can change what runs. */
export const WATCHED = ['apps/desktop', 'apps/server', 'apps/web', 'infra', 'Makefile'];

/** The first match says what a changed file takes. A file that matches nothing changes nothing that runs. */
const RULES: [RegExp, FileImpact][] = [
	[/\.test\.[jt]sx?$/, NONE],
	[
		/^apps\/desktop\/(src|static)\/|^apps\/desktop\/(package\.json|bun\.lock|electron-builder\.yml)$/,
		{ effect: 'desktop' }
	],
	// The backend copies these into the folder it serves as /static when it starts (config.py).
	[/^apps\/web\/public\/(static\/|icon-512\.png$)/, { effect: 'backend', buildsUi: true }],
	// UI_SOURCES in stack.ts.
	[
		/^apps\/web\/(src|public)\/|^apps\/web\/(package\.json|bun\.lock|astro\.config\.mjs|tsconfig\.json)$/,
		{ effect: 'page', buildsUi: true }
	],
	[/^apps\/server\/local_llm\/benchmarks\/serving\//, { effect: 'backend', stopsModel: true }],
	[/^apps\/server\/local_llm\//, { effect: 'backend' }],
	// What `make backend` reads before it starts the backend process.
	[
		/^Makefile$|^apps\/server\/(pyproject\.toml|uv\.lock)$|^infra\/(docker-compose\.yml$|searxng\/|sandbox\/mirror\/)/,
		{ effect: 'restart' }
	]
];

export function fileImpact(path: string): FileImpact {
	return RULES.find(([pattern]) => pattern.test(path))?.[1] ?? NONE;
}

/** One changed file, `id` naming its new content. */
export interface Change {
	path: string;
	id: string;
}

export interface Impact {
	effect: Effect;
	buildsUi: boolean;
	stopsModel: boolean;
	/** Something in the desktop app itself changed, which no update here can apply. */
	desktop: boolean;
	/** The same for the same changes that matter, so a dismissed update stays dismissed. */
	key: string;
}

const rank = (effect: Effect) => EFFECTS.indexOf(effect);

/** What all these changes take together: the strongest of them. */
export function impactOf(changes: Change[]): Impact {
	const matter = changes
		.map((change) => ({ change, impact: fileImpact(change.path) }))
		.filter(({ impact }) => impact.effect !== 'none');
	const ids = [...new Set(matter.map(({ change }) => `${change.path} ${change.id}`))].sort();
	return {
		effect: matter.reduce<Effect>(
			(most, { impact }) => (rank(impact.effect) > rank(most) ? impact.effect : most),
			'none'
		),
		buildsUi: matter.some(({ impact }) => impact.buildsUi),
		stopsModel: matter.some(({ impact }) => impact.stopsModel),
		desktop: matter.some(({ impact }) => impact.effect === 'desktop'),
		key: createHash('sha256').update(ids.join('\n')).digest('hex')
	};
}

/** Whether `now` takes more than what was described and agreed to. */
function exceeds(now: Impact, agreed: Impact): boolean {
	return rank(now.effect) > rank(agreed.effect) || (now.stopsModel && !agreed.stopsModel);
}

// --- The checkout ------------------------------------------------------------------

export interface RunResult {
	code: number;
	stdout: string;
	stderr: string;
}
/** Runs git with these arguments; `shell` runs it in the login shell, for what needs the user's own credentials. */
export type RunGit = (args: string[], env: Record<string, string>, shell?: boolean) => Promise<RunResult>;

/** What GitHub's main holds that the checkout does not. */
export interface Incoming {
	/** The commit a fast-forward would go to. */
	sha: string;
	changes: Change[];
	/** Why it cannot be fast-forwarded to, in words. */
	blocked?: string;
}

const REMOTE = 'refs/remotes/origin/main';

/** `git diff-tree -r -z --raw`'s output: a `:modes shas status` field, then the path. */
export function parseRawDiff(output: string): Change[] {
	const fields = output.split('\0');
	const changes: Change[] = [];
	for (let i = 0; i + 1 < fields.length; i += 2) {
		const [, mode, , sha] = (fields[i] ?? '').split(' ');
		changes.push({ path: fields[i + 1] ?? '', id: `${mode} ${sha}` });
	}
	return changes;
}

/**
 * The local-llm checkout, seen through git. Reading it writes nothing there:
 * a snapshot goes through an index and an object folder of the app's own.
 * Only fetch() (which moves origin/main) and fastForward() change it.
 */
export class Checkout {
	/** The snapshot under way: two at once would share, and break, one index. */
	private taking: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly repo: string,
		private readonly scratch: string,
		private readonly run: RunGit
	) {}

	private async git(args: string[], env: Record<string, string> = {}): Promise<string> {
		const result = await this.run(args, env);
		if (result.code !== 0)
			throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || `exit code ${result.code}`}`);
		return result.stdout;
	}

	private async path(name: string): Promise<string> {
		return resolve(this.repo, (await this.git(['rev-parse', '--git-path', name])).trim());
	}

	/** Where this app's own git objects go, with the checkout's readable beside them. */
	private async objects(): Promise<Record<string, string>> {
		const own = join(this.scratch, 'objects');
		mkdirSync(own, { recursive: true });
		return { GIT_OBJECT_DIRECTORY: own, GIT_ALTERNATE_OBJECT_DIRECTORIES: await this.path('objects') };
	}

	/** Drops the snapshots of an earlier stack. */
	clear(): void {
		rmSync(this.scratch, { recursive: true, force: true });
	}

	/**
	 * The checkout's watched files as they are now, committed or not, as a git
	 * tree. Content, not commits: committing an edit that already runs is not
	 * an update. Null in the middle of a conflicted merge.
	 */
	snapshot(): Promise<string | null> {
		const taken = this.taking.then(() => this.take());
		this.taking = taken.catch(() => {});
		return taken;
	}

	private async take(): Promise<string | null> {
		if (await this.git(['ls-files', '-u'])) return null;
		const index = join(this.scratch, 'index');
		const env = { ...(await this.objects()), GIT_INDEX_FILE: index };
		rmSync(`${index}.lock`, { force: true });
		// Starting from the real index, git reads only the files that changed.
		copyFileSync(await this.path('index'), index);
		await this.git(['add', '-A', '--', ...WATCHED], env);
		return (await this.git(['write-tree'], env)).trim();
	}

	async changed(from: string, to: string): Promise<Change[]> {
		if (from === to) return [];
		return parseRawDiff(
			await this.git(['diff-tree', '-r', '-z', '--raw', '--no-renames', from, to], await this.objects())
		);
	}

	/** Asks GitHub for main. Never prompts: a fetch that needs to ask fails instead. */
	async fetch(): Promise<void> {
		const result = await this.run(
			['fetch', '--quiet', '--no-tags', '--no-auto-maintenance', 'origin', `+refs/heads/main:${REMOTE}`],
			{
				GIT_TERMINAL_PROMPT: '0',
				GCM_INTERACTIVE: 'never',
				SSH_ASKPASS_REQUIRE: 'never',
				GIT_SSH_COMMAND: 'ssh -oBatchMode=yes'
			},
			true
		);
		if (result.code !== 0) throw new Error(result.stderr.trim() || `exit code ${result.code}`);
	}

	async incoming(): Promise<Incoming | null> {
		const remote = await this.run(['rev-parse', '--verify', '--quiet', REMOTE], {});
		if (remote.code !== 0) return null;
		const sha = remote.stdout.trim();
		const [ahead = 0, behind = 0] = (await this.git(['rev-list', '--left-right', '--count', `HEAD...${sha}`]))
			.trim()
			.split(/\s+/)
			.map(Number);
		if (behind === 0) return null;
		const base = (await this.git(['merge-base', 'HEAD', sha])).trim();
		const changes = await this.changed(base, sha);
		const branch = (await this.run(['symbolic-ref', '--short', '--quiet', 'HEAD'], {})).stdout.trim();
		if (branch !== 'main') {
			const where = branch ? `on the branch ${branch}` : 'not on a branch';
			return { sha, changes, blocked: `The checkout is ${where}. Switch it to main to get what is new on GitHub.` };
		}
		if (ahead > 0) {
			return {
				sha,
				changes,
				blocked: "The checkout's main has commits GitHub's does not. Merge or push them yourself first."
			};
		}
		return { sha, changes };
	}

	/** Moves main to `sha`; gives why not, in words, when git refuses. Never stashes, resets or switches branches. */
	async fastForward(sha: string): Promise<string | null> {
		const branch = (await this.run(['symbolic-ref', '--short', '--quiet', 'HEAD'], {})).stdout.trim();
		if (branch !== 'main') return 'The checkout is no longer on main, so nothing was changed.';
		const result = await this.run(['merge', '--ff-only', '--no-autostash', '--quiet', sha], {});
		if (result.code === 0) return null;
		const files = [...result.stderr.matchAll(/^\t(.+)$/gm)].map((match) => match[1]);
		if (/would be overwritten by merge/.test(result.stderr) && files.length > 0) {
			const named = files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');
			return `The update would overwrite your own uncommitted changes to ${named}. Commit or move them, then try again.`;
		}
		return `Git could not bring main up to date: ${result.stderr.trim().split('\n')[0] || `exit code ${result.code}`}`;
	}
}

// --- Finding and applying ------------------------------------------------------------

/** What the page is told (apps/web/src/lib/desktop/updates.ts reads the same shape). */
export interface UpdateState {
	/** `updated`: one is in place, and this window still shows the page from before. */
	status: 'none' | 'available' | 'applying' | 'failed' | 'updated';
	/** Names this offer: apply and dismiss act only on the one the page has shown. */
	offer: number;
	effect: Effect | 'blocked';
	stopsModel: boolean;
	/** The desktop app itself changed too, which takes a rebuild and a reinstall. */
	desktop: boolean;
	/** The interface is built and waits: the page that asked looks once more at what is running, then applies this offer. */
	built?: boolean;
	/** Another app window is open, whose unsaved work a full restart would lose. */
	otherWindows?: boolean;
	/** The step under way. */
	step?: string;
	/** Why it is blocked or failed, or what else to know. */
	message?: string;
	/** After a failure: the server is down, and only a full restart brings it back. */
	needsRestart?: boolean;
}

export const NO_UPDATE: UpdateState = { status: 'none', offer: 0, effect: 'none', stopsModel: false, desktop: false };

/** What the running stack was started from; `desktop` stays as it was at the start, since an update here never applies it. */
export interface Baseline {
	tree: string;
	desktop: string;
}

type CheckoutLike = Pick<Checkout, 'snapshot' | 'changed' | 'fetch' | 'incoming' | 'fastForward'>;

export interface RefreshFailure {
	reason: string;
	/** No backend is left; otherwise the old one goes on as it was. */
	down: boolean;
}

export interface Deps {
	checkout: CheckoutLike;
	/** Builds the interface beside the one in use; false when it failed. */
	build: () => Promise<boolean>;
	/** Before anything is replaced: why the backend cannot be now, or null. */
	prepare: () => Promise<string | null>;
	/** Puts the built interface in place; gives what puts the one before back. */
	swap: () => () => void;
	/** Replaces the backend process; null when the new one answers. */
	refresh: (keepModel: boolean) => Promise<RefreshFailure | null>;
	/** Stops the served model itself, for when no backend is left to do it. */
	stopModel: () => Promise<void>;
	/** Stops everything and starts it again. */
	restart: () => void;
	changed: (state: UpdateState) => void;
	/** Records what the stack now runs, for a launch that finds it after a crash. */
	applied: (baseline: Baseline) => void;
	log: (line: string) => void;
}

interface Offer extends Impact {
	sha?: string;
	blocked?: string;
}

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Updates {
	state: UpdateState = NO_UPDATE;
	private offer: Offer | null = null;
	private count = 0;
	/** The local changes seen by the previous look: an edit is offered once it has been still for one. */
	private lastLocal = '';
	private dismissed = '';
	private looking = false;
	private running: Promise<void> | null = null;
	/** From the swap to the new backend's answer, which a quit waits out. */
	private critical = false;
	private closing = false;
	private lastProblem = '';
	/** Counts applies, so a look that one overtook is thrown away. */
	private applies = 0;
	/** The snapshot the build waiting to be put in place was made from. */
	private builtTree = '';
	/** A refresh failed, so any update has to bring the backend back too. */
	private serverDown = false;

	constructor(
		private baseline: Baseline,
		private readonly deps: Deps
	) {}

	private set(state: UpdateState): void {
		this.state = state;
		this.deps.changed(state);
	}

	/** One look for changes; with `fetch`, GitHub is asked first. A look that fails is retried by the next. */
	async look(fetch: boolean): Promise<void> {
		if (this.looking || this.running || this.closing) return;
		this.looking = true;
		const applies = this.applies;
		const stale = () => applies !== this.applies || this.closing;
		try {
			if (fetch)
				await this.deps.checkout.fetch().catch((error) => this.problem(`could not ask GitHub: ${text(error)}`));
			if (stale()) return;
			const offer = await this.find();
			// An update that began meanwhile, or a quit, makes this look stale.
			if (stale()) {
				this.lastLocal = '';
				return;
			}
			if (offer === undefined) return;
			this.show(offer);
		} catch (error) {
			this.problem(text(error));
		} finally {
			this.looking = false;
		}
	}

	/** Once per problem, not at every look. */
	private problem(message: string): void {
		if (message !== this.lastProblem) this.deps.log(`Looking for updates: ${message}`);
		this.lastProblem = message;
	}

	/** What differs from the running stack, the desktop app compared with how it was when the stack started. */
	private async local(tree: string): Promise<Change[]> {
		const { checkout } = this.deps;
		const isDesktop = (change: Change) => fileImpact(change.path).effect === 'desktop';
		const sinceUpdate = await checkout.changed(this.baseline.tree, tree);
		const sinceStart = await checkout.changed(this.baseline.desktop, tree);
		return [...sinceUpdate.filter((change) => !isDesktop(change)), ...sinceStart.filter(isDesktop)];
	}

	/** The update to offer, null for none, undefined when it is too early to say. */
	private async find(): Promise<Offer | null | undefined> {
		const tree = await this.deps.checkout.snapshot();
		if (tree === null) return undefined;
		const changes = await this.local(tree);
		const local = impactOf(changes);
		const still = local.effect === 'none' || local.key === this.lastLocal;
		this.lastLocal = local.key;
		if (!still) return undefined;
		const incoming = await this.deps.checkout.incoming();
		const github = impactOf(incoming?.changes ?? []);
		if (!incoming || github.effect === 'none') return local.effect === 'none' ? null : local;
		if (!incoming.blocked) return { ...impactOf([...changes, ...incoming.changes]), sha: incoming.sha };
		// What is here already can still be applied; what is on GitHub cannot.
		if (local.effect === 'none') return { ...github, blocked: incoming.blocked };
		return local;
	}

	private show(offer: Offer | null): void {
		if (!offer) {
			this.offer = null;
			// Nothing is left to try again, unless the server is down.
			if (this.state.status !== 'none' && !this.state.needsRestart) this.withdraw();
			return;
		}
		const key = offer.key + (offer.blocked ?? '');
		if (key === this.dismissed) return;
		if (this.offer && key === this.offer.key + (this.offer.blocked ?? '') && this.state.status !== 'none') return;
		this.propose(offer);
	}

	private propose(offer: Offer, message = offer.blocked, built = false): void {
		this.offer = offer;
		this.count += 1;
		this.set({
			status: 'available',
			offer: this.count,
			effect: offer.blocked ? 'blocked' : offer.effect,
			stopsModel: offer.stopsModel,
			desktop: offer.desktop,
			message,
			...(built && { built })
		});
	}

	dismiss(offer: number): void {
		if (offer !== this.state.offer || this.running) return;
		if (this.offer) this.dismissed = this.offer.key + (this.offer.blocked ?? '');
		this.offer = null;
		this.withdraw();
	}

	/** Nothing is on offer any more; without a server, the way to bring it back still is. */
	private withdraw(): void {
		if (this.serverDown) this.fail('The server is not running since the last update.', true);
		else this.set(NO_UPDATE);
	}

	/** Applies the offer the page showed; `done` runs once it is in place. */
	apply(offer: number, done: () => void): void {
		if (offer !== this.state.offer || this.running || this.closing) return;
		const agreed = this.offer;
		const { needsRestart } = this.state;
		if (!needsRestart && (!agreed || agreed.blocked || agreed.effect === 'desktop' || agreed.effect === 'none')) return;
		this.applies += 1;
		this.running = (needsRestart || !agreed ? this.recover() : this.run(agreed))
			.then((applied) => {
				if (applied && !this.closing) done();
			})
			.catch((error) => this.fail(text(error)))
			.finally(() => {
				this.running = null;
				this.critical = false;
			});
	}

	/** Restarts everything after a refresh that left no backend. */
	private async recover(): Promise<boolean> {
		this.step('Restarting local-llm');
		const tree = await this.deps.checkout.snapshot().catch(() => null);
		if (tree && impactOf(await this.local(tree)).stopsModel) await this.deps.stopModel();
		if (!this.closing) this.deps.restart();
		return false;
	}

	private step(step: string): void {
		this.set({
			...this.state,
			status: 'applying',
			built: undefined,
			step,
			message: undefined,
			needsRestart: undefined
		});
	}

	private fail(message: string, needsRestart = false): void {
		this.deps.log(`The update failed: ${message}`);
		this.set({ ...this.state, status: 'failed', built: undefined, step: undefined, message, needsRestart });
	}

	private async run(agreed: Offer): Promise<boolean> {
		const { checkout, build, prepare, swap, refresh, restart, applied, stopModel } = this.deps;
		this.step('Getting the changes');
		if (agreed.sha) {
			const refused = await checkout.fastForward(agreed.sha);
			if (refused) {
				this.fail(refused);
				return false;
			}
		}
		const tree = await checkout.snapshot();
		if (tree === null) {
			this.fail('The checkout is in the middle of a merge. Finish it, then try again.');
			return false;
		}
		const now = impactOf(await this.local(tree));
		if (exceeds(now, agreed)) {
			// Edited since the offer: what would happen is no longer what was said.
			this.propose(now, 'More has changed since you clicked. Look again before updating.');
			return false;
		}
		if (this.closing) return false;
		if (!this.serverDown && (now.effect === 'none' || now.effect === 'desktop')) {
			// Undone since the offer.
			if (now.effect === 'desktop') this.propose(now);
			else {
				this.offer = null;
				this.set(NO_UPDATE);
			}
			return false;
		}
		// A backend stops its own model; with none left, this app has to.
		if (this.serverDown && now.stopsModel) await stopModel();
		if (this.closing) return false;
		if (now.effect === 'restart') {
			this.step('Restarting local-llm');
			restart();
			return false;
		}
		if (now.buildsUi && this.builtTree !== tree) {
			this.builtTree = '';
			this.step('Building the interface');
			if (!(await build())) {
				if (!this.closing) this.fail('The interface did not build, so nothing was changed. The log shows why.');
				return false;
			}
			this.builtTree = tree;
			if (now.effect === 'backend' && !this.serverDown && !this.closing) {
				// The page stayed in use while this was built, so a reply or a job may have begun since.
				this.propose(now, undefined, true);
				return false;
			}
		}
		const replaces = now.effect === 'backend' || this.serverDown;
		const refused = replaces ? await prepare() : null;
		if (refused) {
			this.fail(refused);
			return false;
		}
		if (this.closing) return false;
		this.critical = true;
		let undo = () => {};
		if (now.buildsUi) {
			this.builtTree = '';
			undo = swap();
		}
		if (replaces) {
			this.step('Restarting the server');
			const failure = await refresh(!now.stopsModel);
			this.serverDown = failure?.down ?? false;
			if (failure) {
				// The backend that goes on is the one the old interface was made for.
				if (!failure.down) undo();
				this.fail(failure.reason, failure.down);
				return false;
			}
		}
		this.baseline = { tree, desktop: this.baseline.desktop };
		applied(this.baseline);
		this.offer = null;
		this.lastLocal = '';
		this.set(NO_UPDATE);
		return true;
	}

	/** The app is closing: nothing new begins, and a restart of the backend under way is waited for. */
	async close(): Promise<void> {
		this.closing = true;
		if (this.critical) await this.running;
	}

	/** An update is replacing the backend, which a quit has to wait for. */
	get busy(): boolean {
		return this.critical;
	}
}
