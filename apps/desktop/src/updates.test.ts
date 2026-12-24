import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Checkout, type Deps, fileImpact, type Incoming, impactOf, type RunGit, Updates } from './updates';

describe('what a changed file takes', () => {
	it.each([
		['apps/web/src/components/App.tsx', { effect: 'page', buildsUi: true }],
		['apps/web/bun.lock', { effect: 'page', buildsUi: true }],
		['apps/web/public/static/logo.png', { effect: 'backend', buildsUi: true }],
		['apps/server/local_llm/main.py', { effect: 'backend' }],
		['apps/server/local_llm/benchmarks/evaluation/harness.py', { effect: 'backend' }],
		['apps/server/local_llm/benchmarks/serving/launcher.py', { effect: 'backend', stopsModel: true }],
		['apps/server/uv.lock', { effect: 'restart' }],
		['Makefile', { effect: 'restart' }],
		['infra/docker-compose.yml', { effect: 'restart' }],
		['infra/sandbox/mirror/nginx.conf', { effect: 'restart' }],
		['apps/desktop/src/main.ts', { effect: 'desktop' }],
		['apps/desktop/src/main.stop.test.ts', { effect: 'none' }],
		['apps/web/src/components/App.test.tsx', { effect: 'none' }],
		['apps/web/e2e/chat.spec.ts', { effect: 'none' }],
		['apps/server/tests/test_main.py', { effect: 'none' }],
		['infra/sandbox/image-freeze-r.txt', { effect: 'none' }],
		['infra/power-cap/README.md', { effect: 'none' }],
		['docs/decisions.md', { effect: 'none' }]
	])('%s', (path, impact) => {
		expect(fileImpact(path)).toEqual(impact);
	});

	it('takes the strongest of a mixed change, and names the same change the same', () => {
		const a = { path: 'apps/web/src/a.ts', id: '1' };
		const b = { path: 'apps/server/local_llm/b.py', id: '2' };
		const docs = { path: 'docs/x.md', id: '3' };
		expect(impactOf([a, b])).toMatchObject({ effect: 'backend', buildsUi: true, stopsModel: false });
		expect(impactOf([a, b]).key).toBe(impactOf([docs, b, a, a]).key);
		expect(impactOf([a]).key).not.toBe(impactOf([{ ...a, id: '9' }]).key);
	});
});

/** A checkout with a GitHub of its own, both real git repositories. */
describe('the checkout', () => {
	let root: string;
	let repo: string;
	let other: string;
	let checkout: Checkout;
	const git = (cwd: string, ...args: string[]) =>
		execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
			cwd,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
	const write = (dir: string, path: string, text: string) => {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	};
	const commit = (dir: string, path: string, text: string) => {
		write(dir, path, text);
		git(dir, 'add', '-A');
		git(dir, 'commit', '-q', '-m', path);
	};
	const run: RunGit = (args, env) =>
		new Promise((resolve) =>
			execFile('git', ['-C', repo, ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) =>
				resolve({ code: error ? Number(error.code) : 0, stdout, stderr })
			)
		);

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'lllm updates-'));
		repo = join(root, 'repo');
		other = join(root, 'other');
		mkdirSync(other);
		git(other, 'init', '-q', '-b', 'main');
		for (const dir of ['apps/desktop', 'apps/server', 'apps/web', 'infra']) write(other, `${dir}/keep`, '');
		write(other, '.gitignore', 'ignored\n');
		commit(other, 'Makefile', 'all:\n');
		git(root, 'clone', '-q', other, repo);
		checkout = new Checkout(repo, join(root, 'scratch'), run);
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	const changedSince = async (before: string) =>
		(await checkout.changed(before, (await checkout.snapshot()) as string)).map((c) => c.path);

	it('sees edits, new files and deletions, and writes nothing in the checkout', async () => {
		const before = (await checkout.snapshot()) as string;
		const objects = readdirSync(join(repo, '.git', 'objects')).sort();
		const index = readFileSync(join(repo, '.git', 'index'));
		write(repo, 'apps/server/new.py', 'x');
		write(repo, 'apps/server/ignored', 'x');
		write(repo, 'big.json', 'outside what is watched');
		rmSync(join(repo, 'apps/web/keep'));
		expect(await changedSince(before)).toEqual(['apps/server/new.py', 'apps/web/keep']);
		expect(readdirSync(join(repo, '.git', 'objects')).sort()).toEqual(objects);
		expect(readFileSync(join(repo, '.git', 'index')).equals(index)).toBe(true);
	});

	it('does not take committing an edit that already runs for a change', async () => {
		write(repo, 'apps/server/new.py', 'x');
		const before = (await checkout.snapshot()) as string;
		commit(repo, 'apps/server/new.py', 'x');
		expect(await changedSince(before)).toEqual([]);
	});

	it('finds what GitHub has and fast-forwards to it, keeping unrelated edits', async () => {
		expect(await checkout.incoming()).toBeNull();
		commit(other, 'apps/server/new.py', 'x');
		await checkout.fetch();
		const incoming = (await checkout.incoming()) as Incoming;
		expect(incoming.changes.map((c) => c.path)).toEqual(['apps/server/new.py']);
		expect(incoming.blocked).toBeUndefined();
		write(repo, 'Makefile', 'mine');
		expect(await checkout.fastForward(incoming.sha)).toBeNull();
		expect(git(repo, 'rev-parse', 'HEAD')).toBe(incoming.sha);
		expect(readFileSync(join(repo, 'Makefile'), 'utf8')).toBe('mine');
	});

	it('changes nothing when an edit would be overwritten, and names the file', async () => {
		commit(other, 'Makefile', 'theirs');
		await checkout.fetch();
		const head = git(repo, 'rev-parse', 'HEAD');
		write(repo, 'Makefile', 'mine');
		const { sha } = (await checkout.incoming()) as Incoming;
		expect(await checkout.fastForward(sha)).toContain('your own uncommitted changes to Makefile');
		expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
		expect(readFileSync(join(repo, 'Makefile'), 'utf8')).toBe('mine');
	});

	it('is blocked on another branch, and on a main with commits of its own', async () => {
		commit(other, 'apps/server/new.py', 'x');
		await checkout.fetch();
		git(repo, 'switch', '-q', '-c', 'feature');
		const incoming = (await checkout.incoming()) as Incoming;
		expect(incoming.blocked).toContain('on the branch feature');
		expect(await checkout.fastForward(incoming.sha)).toContain('no longer on main');
		git(repo, 'switch', '-q', 'main');
		commit(repo, 'apps/web/own', 'x');
		expect((await checkout.incoming())?.blocked).toContain('has commits');
	});

	it('takes no snapshot in the middle of a conflicted merge', async () => {
		commit(other, 'Makefile', 'theirs');
		commit(repo, 'Makefile', 'mine');
		await checkout.fetch();
		expect(() => git(repo, 'merge', 'origin/main')).toThrow();
		expect(await checkout.snapshot()).toBeNull();
	});

	it('says why a fetch failed', async () => {
		git(repo, 'remote', 'set-url', 'origin', join(root, 'nowhere'));
		await expect(checkout.fetch()).rejects.toThrow(/nowhere/);
		expect(existsSync(join(repo, '.git', 'index.lock'))).toBe(false);
	});
});

describe('offering and applying', () => {
	const SERVER = { path: 'apps/server/local_llm/a.py', id: '1' };
	const PAGE = { path: 'apps/web/src/a.ts', id: '1' };
	const DESKTOP = { path: 'apps/desktop/src/a.ts', id: '1' };
	let local: { path: string; id: string }[];
	let incoming: Incoming | null;
	let deps: { [K in keyof Omit<Deps, 'checkout'>]: ReturnType<typeof vi.fn> } & Pick<Deps, 'checkout'>;
	let order: string[];
	let updates: Updates;
	const done = vi.fn();
	const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

	beforeEach(() => {
		local = [];
		incoming = null;
		order = [];
		done.mockReset();
		const step = <T>(name: string, value: T) =>
			vi.fn(async () => {
				order.push(name);
				return value;
			});
		deps = {
			checkout: {
				snapshot: async () => JSON.stringify(local),
				changed: async (from, to) => (from === to ? [] : local),
				fetch: step('fetch', undefined),
				incoming: async () => incoming,
				fastForward: step('merge', null)
			},
			build: step('build', true),
			prepare: vi.fn(async () => null),
			swap: vi.fn(() => {
				order.push('swap');
				return () => void order.push('swap back');
			}),
			refresh: step('refresh', null),
			stopModel: step('stop model', undefined),
			restart: vi.fn(),
			changed: vi.fn(),
			applied: vi.fn(),
			log: vi.fn()
		};
		updates = new Updates({ tree: 'start', desktop: 'start' }, deps as unknown as Deps);
	});
	const DOWN = { reason: 'did not start', down: true };
	const apply = async () => {
		updates.apply(updates.state.offer, done);
		await settle();
	};

	it('offers a local edit only once it has been still for a look', async () => {
		local = [SERVER];
		await updates.look(false);
		expect(updates.state.status).toBe('none');
		local = [{ ...SERVER, id: '2' }];
		await updates.look(false);
		expect(updates.state.status).toBe('none');
		await updates.look(false);
		expect(updates.state).toMatchObject({ status: 'available', effect: 'backend' });
	});

	it('offers what GitHub has at the first look, asking it only when told to', async () => {
		incoming = { sha: 'abc', changes: [SERVER] };
		await updates.look(true);
		await updates.look(false);
		expect(order).toEqual(['fetch']);
		expect(updates.state).toMatchObject({ status: 'available', effect: 'backend', offer: 1 });
	});

	it('goes on looking here when GitHub cannot be asked, and logs it once', async () => {
		deps.checkout.fetch = async () => Promise.reject(new Error('offline'));
		local = [PAGE];
		await updates.look(true);
		await updates.look(true);
		expect(updates.state.status).toBe('available');
		expect(deps.log).toHaveBeenCalledTimes(1);
	});

	it('says nothing for documentation, and withdraws an offer that was undone', async () => {
		incoming = { sha: 'abc', changes: [{ path: 'docs/a.md', id: '1' }] };
		await updates.look(false);
		expect(updates.state.status).toBe('none');
		incoming = { sha: 'abc', changes: [SERVER] };
		await updates.look(false);
		incoming = null;
		await updates.look(false);
		expect(updates.state.status).toBe('none');
	});

	it('stays dismissed until something newer', async () => {
		incoming = { sha: 'abc', changes: [SERVER] };
		await updates.look(false);
		updates.dismiss(updates.state.offer);
		await updates.look(false);
		expect(updates.state.status).toBe('none');
		incoming = { sha: 'def', changes: [SERVER, PAGE] };
		await updates.look(false);
		expect(updates.state.status).toBe('available');
	});

	it('merges, builds, swaps, then replaces the backend, keeping the model', async () => {
		incoming = { sha: 'abc', changes: [SERVER, PAGE] };
		await updates.look(false);
		local = [SERVER, PAGE];
		await apply();
		// Built, and waiting for the page to look again at what is running.
		expect(order).toEqual(['merge', 'build']);
		expect(updates.state).toMatchObject({ status: 'available', offer: 2, built: true, effect: 'backend' });
		await apply();
		expect(order).toEqual(['merge', 'build', 'swap', 'refresh']);
		expect(deps.refresh).toHaveBeenCalledWith(true);
		expect(deps.applied).toHaveBeenCalledWith({ tree: JSON.stringify(local), desktop: 'start' });
		expect(done).toHaveBeenCalledTimes(1);
		expect(updates.state.status).toBe('none');
		incoming = null;
		await updates.look(false);
		await updates.look(false);
		expect(updates.state.status).toBe('none');
	});

	it('leaves the backend alone for the interface only', async () => {
		local = [PAGE];
		await updates.look(false);
		await updates.look(false);
		await apply();
		expect(order).toEqual(['build', 'swap']);
		expect(done).toHaveBeenCalled();
	});

	it('changes nothing when the interface does not build, and can be tried again', async () => {
		local = [PAGE, SERVER];
		await updates.look(false);
		await updates.look(false);
		deps.build.mockResolvedValueOnce(false);
		await apply();
		expect(updates.state).toMatchObject({ status: 'failed', needsRestart: false });
		expect(order).toEqual([]);
		expect(done).not.toHaveBeenCalled();
		await apply();
		expect(updates.state).toMatchObject({ built: true });
		await apply();
		expect(done).toHaveBeenCalledTimes(1);
	});

	it('builds again when something changed while a build waited', async () => {
		local = [PAGE, SERVER];
		await updates.look(false);
		await updates.look(false);
		await apply();
		local = [{ ...PAGE, id: '2' }, SERVER];
		await apply();
		expect(order).toEqual(['build', 'build']);
	});

	it('withdraws a failure once the change is undone, and an offer undone at the click', async () => {
		local = [PAGE];
		await updates.look(false);
		await updates.look(false);
		deps.build.mockResolvedValueOnce(false);
		await apply();
		local = [];
		await updates.look(false);
		expect(updates.state.status).toBe('none');

		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		local = [];
		await apply();
		expect(updates.state.status).toBe('none');
		expect(done).not.toHaveBeenCalled();
	});

	it('throws away a look that an apply overtook', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		let fetched: () => void = () => {};
		deps.checkout.fetch = () => new Promise<void>((resolve) => (fetched = resolve));
		const look = updates.look(true);
		await apply();
		const snapshot = vi.spyOn(deps.checkout, 'snapshot');
		fetched();
		await look;
		expect(snapshot).not.toHaveBeenCalled();
		expect(updates.state.status).toBe('none');
	});

	it('does not apply what was dismissed', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		updates.dismiss(updates.state.offer);
		await apply();
		expect(order).toEqual([]);
	});

	it('offers another try, not a restart, when the old backend was not replaced', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		deps.refresh.mockResolvedValueOnce({ reason: 'busy', down: false });
		await apply();
		expect(updates.state).toMatchObject({ status: 'failed', needsRestart: false, message: 'busy' });
		await apply();
		expect(deps.restart).not.toHaveBeenCalled();
		expect(done).toHaveBeenCalledTimes(1);
	});

	it('keeps the way back to a server when the offer that replaced the failure goes away', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		deps.refresh.mockResolvedValueOnce(DOWN);
		await apply();
		local = [PAGE];
		await updates.look(false);
		await updates.look(false);
		expect(updates.state.status).toBe('available');
		updates.dismiss(updates.state.offer);
		expect(updates.state).toMatchObject({ status: 'failed', needsRestart: true });
		local = [];
		await updates.look(false);
		await apply();
		expect(deps.restart).toHaveBeenCalledTimes(1);
	});

	it('leaves the interface in use alone when the backend is not replaced', async () => {
		local = [SERVER, PAGE];
		await updates.look(false);
		await updates.look(false);
		await apply();
		deps.prepare.mockResolvedValueOnce('busy');
		await apply();
		expect(order).toEqual(['build']);
		expect(updates.state).toMatchObject({ status: 'failed', message: 'busy', needsRestart: false });
		deps.refresh.mockResolvedValueOnce({ reason: 'not replaced', down: false });
		await apply();
		expect(order).toEqual(['build', 'swap', 'swap back']);
	});

	it('stops the model itself for a serving change when no backend is left to', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		deps.refresh.mockResolvedValueOnce(DOWN);
		await apply();
		local = [{ path: 'apps/server/local_llm/benchmarks/serving/launcher.py', id: '1' }];
		await updates.look(false);
		await updates.look(false);
		await apply();
		expect(order).toEqual(['stop model', 'refresh']);
	});

	it('stops at a refused fast-forward and says why', async () => {
		incoming = { sha: 'abc', changes: [SERVER] };
		await updates.look(false);
		deps.checkout.fastForward = async () => 'would overwrite';
		await apply();
		expect(updates.state).toMatchObject({ status: 'failed', message: 'would overwrite' });
		expect(order).toEqual([]);
	});

	it('asks again when the change grew beyond what was agreed to', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		local = [SERVER, { path: 'apps/server/local_llm/benchmarks/serving/launcher.py', id: '1' }];
		await apply();
		expect(order).toEqual([]);
		expect(updates.state).toMatchObject({ status: 'available', offer: 2, stopsModel: true });
		expect(updates.state.message).toContain('Look again');
	});

	it('acts only on the offer the page showed', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		updates.apply(updates.state.offer + 1, done);
		updates.dismiss(updates.state.offer + 1);
		await settle();
		expect(order).toEqual([]);
		expect(updates.state.status).toBe('available');
	});

	it('restarts everything for a change make has to apply', async () => {
		local = [{ path: 'apps/server/uv.lock', id: '1' }, PAGE];
		await updates.look(false);
		await updates.look(false);
		await apply();
		expect(deps.restart).toHaveBeenCalledTimes(1);
		expect(order).toEqual([]);
	});

	it('brings the backend back with whatever fixes a failed refresh', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		deps.refresh.mockResolvedValueOnce(DOWN);
		await apply();
		expect(updates.state).toMatchObject({ status: 'failed', needsRestart: true, message: 'did not start' });
		// The fix leaves only the interface changed, but there is no backend to serve it.
		local = [PAGE];
		await updates.look(false);
		await updates.look(false);
		expect(updates.state).toMatchObject({ status: 'available', effect: 'page' });
		await apply();
		expect(order).toEqual(['build', 'swap', 'refresh']);
		expect(done).toHaveBeenCalledTimes(1);
	});

	it('restarts everything when asked again after a failed refresh', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		deps.refresh.mockResolvedValueOnce(DOWN);
		await apply();
		await apply();
		expect(deps.restart).toHaveBeenCalledTimes(1);
	});

	it('only tells of a change to the desktop app, and still tells after another update', async () => {
		local = [DESKTOP];
		await updates.look(false);
		await updates.look(false);
		expect(updates.state).toMatchObject({ status: 'available', effect: 'desktop' });
		await apply();
		expect(order).toEqual([]);
		local = [DESKTOP, SERVER];
		await updates.look(false);
		await updates.look(false);
		await apply();
		expect(done).toHaveBeenCalledTimes(1);
		await updates.look(false);
		await updates.look(false);
		expect(updates.state).toMatchObject({ status: 'available', effect: 'desktop', desktop: true });
	});

	it('says why GitHub’s changes cannot be had, and still offers the local ones', async () => {
		incoming = { sha: 'abc', changes: [SERVER], blocked: 'on another branch' };
		await updates.look(false);
		expect(updates.state).toMatchObject({ effect: 'blocked', message: 'on another branch' });
		await apply();
		expect(order).toEqual([]);
		local = [PAGE];
		await updates.look(false);
		await updates.look(false);
		expect(updates.state).toMatchObject({ effect: 'page' });
		await apply();
		expect(order).toEqual(['build', 'swap']);
	});

	it('begins nothing once the app is closing, and lets a refresh under way finish', async () => {
		local = [SERVER];
		await updates.look(false);
		await updates.look(false);
		let answer: (failure: null) => void = () => {};
		deps.refresh.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		await apply();
		expect(updates.busy).toBe(true);
		let closed = false;
		void updates.close().then(() => (closed = true));
		await settle();
		expect(closed).toBe(false);
		answer(null);
		await settle();
		expect(closed).toBe(true);
		expect(done).not.toHaveBeenCalled();
	});
});
