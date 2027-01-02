import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { BenchmarksLayout, blockingJob, chipState, servedState } from './BenchmarksLayout';

vi.mock('@/lib/apis/benchmarks', async (importOriginal) => {
	const real = await importOriginal<typeof import('@/lib/apis/benchmarks')>();
	return {
		...real,
		checkServe: vi.fn(),
		getLive: vi.fn(),
		getLiveStatus: vi.fn(),
		getRecentSweeps: vi.fn(),
		getPrescreenSweeps: vi.fn(),
		getTestsStatus: vi.fn(),
		getRetrievalStatus: vi.fn()
	};
});

const renderAt = (path: string) => {
	const router = createMemoryRouter(
		[
			{
				path: '/benchmarks',
				element: <BenchmarksLayout />,
				children: [
					{ index: true, element: <p>overview page</p> },
					{ path: '*', element: <p>bench page</p> }
				]
			}
		],
		{ initialEntries: [path] }
	);
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	);
};

const signIn = () => {
	useAuthStore.setState({ status: 'authenticated', token: 't', user: { id: 'u1', role: 'admin' } } as never);
	useConfigStore.setState({ config: { name: 'local-llm', version: '0', features: { enable_benchmarks: true } } });
};

beforeEach(() => {
	vi.mocked(api.checkServe).mockResolvedValue({
		port: 8090,
		model: null,
		profile: 'qwen38',
		running: false,
		ready: false
	});
	vi.mocked(api.getLiveStatus).mockResolvedValue({ run: null });
	vi.mocked(api.getRecentSweeps).mockResolvedValue({ sweeps: [] });
	vi.mocked(api.getPrescreenSweeps).mockResolvedValue({ sweeps: [], running: false, active: null, last_error: null });
	vi.mocked(api.getTestsStatus).mockResolvedValue({ active: false, job: null, suite_run_id: null, started_at: null });
	vi.mocked(api.getRetrievalStatus).mockResolvedValue({ active: false, job: null });
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('BenchmarksLayout', () => {
	it('opens with the Benchmarks heading and the tabs in workflow order, the open one current (LAY-5, NAV-1, NAV-2)', async () => {
		signIn();
		renderAt('/benchmarks');
		expect(screen.getByRole('heading', { level: 1, name: 'Benchmarks' })).toBeInTheDocument();
		const nav = screen.getByRole('navigation', { name: 'Benchmarks' });
		const links = within(nav).getAllByRole('link');
		expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
			['Overview', '/benchmarks'],
			['Run', '/benchmarks/tests'],
			['Tune', '/benchmarks/prescreen'],
			['Results', '/benchmarks/compare']
		]);
		// Now | Measure | Read.
		expect(nav.querySelectorAll('[data-slot="tab-group-separator"]')).toHaveLength(2);
		expect(links.filter((l) => l.getAttribute('aria-current')).map((l) => l.textContent)).toEqual(['Overview']);
		expect(screen.getAllByRole('navigation')).toHaveLength(1);
		expect(screen.getByText('overview page')).toBeInTheDocument();
		expect(await screen.findByText('Nothing running')).toBeInTheDocument();
	});

	it.each([
		['prescreen', 'Tune', ['Pre-screen', 'Tune sweep'], 'Pre-screen'],
		['tune', 'Tune', ['Pre-screen', 'Tune sweep'], 'Tune sweep'],
		['answers', 'Results', ['Compare', 'Answers', 'Report'], 'Answers']
	])('lists the pages of the open tab, every old page among them (/%s)', (path, tab, pages, current) => {
		signIn();
		renderAt(`/benchmarks/${path}`);
		const open = (name: string) =>
			within(screen.getByRole('navigation', { name }))
				.getAllByRole('link')
				.filter((l) => l.getAttribute('aria-current') === 'page')
				.map((l) => l.textContent);
		expect(open('Benchmarks')).toEqual([tab]);
		const strip = screen.getByRole('navigation', { name: `${tab} pages` });
		expect(
			within(strip)
				.getAllByRole('link')
				.map((l) => l.textContent)
		).toEqual(pages);
		expect(open(`${tab} pages`)).toEqual([current]);
	});

	it('shows a skeleton, not "Loading…", while the session loads (STA-2)', () => {
		useAuthStore.setState({ status: 'pending', user: null } as never);
		useConfigStore.setState({ config: null });
		renderAt('/benchmarks/tests');
		expect(screen.getByRole('status').textContent).toBe('Loading benchmarks');
		expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
		expect(api.checkServe).not.toHaveBeenCalled();
	});

	it("says what is served, with the recorded run's config, and links to Server (B-D2)", async () => {
		vi.mocked(api.checkServe).mockResolvedValue({
			port: 8090,
			model: 'qwen3.8-27b',
			profile: 'qwen38',
			running: true,
			ready: true
		});
		vi.mocked(api.getLiveStatus).mockResolvedValue({
			run: { run_id: 'r1', config_id: 'c98ef02c11aa', model: 'qwen3.8-27b' }
		});
		signIn();
		renderAt('/benchmarks/compare');
		const link = await screen.findByRole('link', { name: 'Open Server' });
		expect(link.getAttribute('href')).toBe('/server');
		expect(link.closest('p')?.textContent).toBe('Serving qwen38 · c98ef02c. Open Server');
		// What is served is not a job, so the chip does not repeat it.
		expect(screen.getByRole('status').textContent).toBe('Nothing running');
		// The light read, never Live's sample summary, on every tab.
		expect(api.getLiveStatus).toHaveBeenCalledWith('t');
		expect(api.getLive).not.toHaveBeenCalled();
	});

	it('says the status is unavailable when a read fails and nothing else is known (STA-4)', async () => {
		vi.mocked(api.checkServe).mockRejectedValue('backend restarting');
		vi.mocked(api.getTestsStatus).mockRejectedValue('backend restarting');
		signIn();
		renderAt('/benchmarks/tests');
		expect(await screen.findByText('Status unavailable')).toBeInTheDocument();
		expect(await screen.findByText(/Can't tell what is served/)).toBeInTheDocument();
	});
});

describe('blockingJob', () => {
	it('names a search or a retrieval run, which a model cannot be served beside, but not a test run', () => {
		const tests = { active: true, job: 'run' as const, progress: null };
		expect(blockingJob({ tune: { running: true, running_sweep: 's1' } })).toEqual({
			label: 'Tune sweep running',
			to: '/benchmarks/tune?sweep=s1'
		});
		expect(blockingJob({ prescreen: { running: true } })?.label).toBe('Pre-screen running');
		expect(blockingJob({ retrieval: { active: true, job: 'run', progress: null } })?.label).toBe('Retrieval running');
		expect(blockingJob({ tests } as never)).toBeNull();
	});
});

describe('servedState', () => {
	it('names a served model, then a recorded run, else nothing', () => {
		expect(servedState({ check: { running: true, profile: 'qwen38' } })).toEqual({
			verb: 'Serving',
			name: 'qwen38',
			detail: undefined
		});
		expect(servedState({ check: { running: true, profile: null } })?.name).toBe('a model');
		expect(
			servedState({ check: { running: false }, live: { run: { config_id: 'bd04a851', model: 'qwen3.8-27b' } } })
		).toEqual({ verb: 'Recording', name: 'qwen3.8-27b', detail: 'bd04a851' });
		expect(servedState({ live: { run: { config_id: null, model: null } } })?.name).toBe('a run');
		expect(servedState({ check: { running: false }, live: { run: null } })).toBeNull();
	});
});

describe('chipState', () => {
	it('puts a pre-screen first, then a tune sweep, else nothing', () => {
		const sweeps = { running_sweep: 't-1', running: true };
		expect(chipState({ tune: sweeps, prescreen: { running: true, active: { sweep_id: 'p 1' } } })).toEqual({
			label: 'Pre-screen running',
			to: '/benchmarks/prescreen?sweep=p+1'
		});
		expect(chipState({ tune: sweeps, prescreen: { running: true } })?.to).toBe('/benchmarks/prescreen');
		expect(chipState({ tune: sweeps })).toEqual({ label: 'Tune sweep running', to: '/benchmarks/tune?sweep=t-1' });
		expect(chipState({ tune: { running_sweep: null, running: false } })).toBeNull();
		expect(chipState({ tune: null })).toBeNull();
	});

	it('names a running Tests job after a sweep, says how far it is, and links to Tests', () => {
		const run = { active: true, job: 'run' } as const;
		const progress = { done: 112, total: 1200, outcomes: {}, tier: 'full', model: 'm', model_entry: null };
		expect(chipState({ tests: run })).toEqual({ label: 'Tests running', detail: undefined, to: '/benchmarks/tests' });
		expect(chipState({ tests: { ...run, progress } })?.detail).toBe('112 of 1,200');
		expect(chipState({ tests: { active: true, job: 'fetch' } })?.label).toBe('Fetching datasets');
		expect(chipState({ tests: { active: true, job: 'selfcheck' } })?.label).toBe('Selfcheck running');
		expect(chipState({ tests: { active: true, job: 'item' } })?.label).toBe('Testing one item');
		expect(chipState({ tune: { running_sweep: null, running: true }, tests: run })?.label).toBe('Tune sweep running');
		// A finished job names its kind but is not running.
		expect(chipState({ tests: { active: false, job: 'run' } })).toBeNull();
	});

	it('names a retrieval job without a link, as it has no page yet', () => {
		const progress = { stage: 'searching', done: 3, total: 9, setup: null };
		expect(chipState({ retrieval: { active: true, job: 'run', progress } })).toEqual({
			label: 'Retrieval running',
			detail: '3 of 9'
		});
	});

	it('shows a running Tests job from the status read', async () => {
		vi.mocked(api.getTestsStatus).mockResolvedValue({
			active: true,
			job: 'run',
			suite_run_id: 'S1',
			started_at: 1
		});
		renderAt('/benchmarks/answers');
		expect(await screen.findByRole('link', { name: /Tests running/ })).toHaveAttribute('href', '/benchmarks/tests');
	});

	it('does not call a sweep running when no sweep task is alive, however its row reads (#1053)', () => {
		// A backend that died mid-sweep leaves the row without a verdict, which the list reads as 'running'.
		const dead = { running_sweep: 't-dead', running: false };
		expect(chipState({ tune: dead })).toBeNull();
		expect(chipState({ tune: {} })).toBeNull();
		// A resumed older sweep's row still has its last verdict; the server names it.
		const resumed = { running_sweep: 't-old', running: true };
		expect(chipState({ tune: resumed })?.to).toBe('/benchmarks/tune?sweep=t-old');
		expect(chipState({ tune: { running_sweep: null, running: true } })?.to).toBe('/benchmarks/tune');
	});
});
