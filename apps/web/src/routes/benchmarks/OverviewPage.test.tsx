import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { OverviewPage, recentText } from './OverviewPage';

vi.mock('@/lib/apis/benchmarks', async (importOriginal) => {
	const real = await importOriginal<typeof import('@/lib/apis/benchmarks')>();
	return {
		...real,
		checkServe: vi.fn(),
		getLiveStatus: vi.fn(),
		getRecentSweeps: vi.fn(),
		getPrescreenSweeps: vi.fn(),
		getTestsStatus: vi.fn(),
		getRetrievalStatus: vi.fn(),
		getTestOptions: vi.fn(),
		getLeaders: vi.fn(),
		getRecent: vi.fn()
	};
});

const IDLE = { active: false, job: null, suite_run_id: null, started_at: null };

const setup = (over: Partial<api.LeaderSetup> = {}): api.LeaderSetup => ({
	setup: 'ling3 @ c1',
	model: 'ling3',
	model_entry: null,
	config_id: 'c98ef02c11aa',
	effort: 'medium',
	n_problems: 100,
	pass_rate: 0.9,
	pass_rate_ci: [0.82, 0.95],
	last_run: '2026-12-30T10:00:00Z',
	...over
});

const leader = (over: Partial<api.Leader> = {}): api.Leader => ({
	benchmark: 'mbpp',
	name: 'MBPP+',
	group: 'bare',
	block: 'b',
	system: '-',
	item_window: null,
	leader: setup(),
	next_best: null,
	pair: null,
	partial: 0,
	...over
});

let client: QueryClient;

const renderPage = (path = '/benchmarks') => {
	const router = createMemoryRouter([{ path: '/benchmarks', element: <OverviewPage /> }], { initialEntries: [path] });
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	);
	return router;
};

beforeEach(() => {
	useAuthStore.setState({ status: 'authenticated', token: 't', user: { id: 'u1', role: 'admin' } } as never);
	vi.mocked(api.checkServe).mockResolvedValue({ running: false, ready: false, port: 8090, model: null, profile: null });
	vi.mocked(api.getLiveStatus).mockResolvedValue({ run: null });
	vi.mocked(api.getRecentSweeps).mockResolvedValue({ sweeps: [], running: false });
	vi.mocked(api.getPrescreenSweeps).mockResolvedValue({ sweeps: [], running: false, active: null, last_error: null });
	vi.mocked(api.getTestsStatus).mockResolvedValue(IDLE);
	vi.mocked(api.getRetrievalStatus).mockResolvedValue({ active: false, job: null });
	vi.mocked(api.getTestOptions).mockResolvedValue({ tiers: ['full', 'smoke', 'standard'] } as never);
	vi.mocked(api.getLeaders).mockResolvedValue({ tier: 'standard', leaders: [] });
	vi.mocked(api.getRecent).mockResolvedValue({ recent: [] });
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('Overview: what is running', () => {
	it('names the last thing to finish when nothing runs', async () => {
		vi.mocked(api.getRecent).mockResolvedValue({
			recent: [{ kind: 'prescreen', id: 'P', ended_at: 1_700_000_000, subject: 'ling3', result: 'done' }]
		});
		renderPage();
		const now = await screen.findByRole('region', { name: 'Now' });
		await waitFor(() => expect(now).toHaveTextContent(/The last to finish was pre-screen on ling3, 2023-11-1/));
		expect(screen.getAllByRole('link', { name: 'Set up a run' })[0]).toHaveAttribute('href', '/benchmarks/tests');
	});

	it('shows a running test, how far it is and what it graded', async () => {
		vi.mocked(api.getTestsStatus).mockResolvedValue({
			active: true,
			job: 'run',
			suite_run_id: 'S1',
			started_at: Date.now() - 600_000,
			progress: {
				done: 10,
				total: 40,
				outcomes: { fail_error: 3, pass: 7 },
				tier: 'smoke',
				model: 'm',
				model_entry: 'Coder'
			}
		});
		renderPage();
		const now = await screen.findByRole('region', { name: 'Tests running on Coder' });
		expect(within(now).getByText('The smoke tier, answered as a chat.')).toBeInTheDocument();
		expect(within(now).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '10');
		expect(within(now).getByText('10 of 40 items graded · 10 min elapsed · about 30 min left')).toBeInTheDocument();
		const graded = within(now).getByRole('list', { name: 'Graded so far' });
		expect(
			within(graded)
				.getAllByRole('listitem')
				.map((li) => li.textContent)
		).toEqual(['passed7', 'error3']);
		expect(screen.getByRole('link', { name: 'Open the running job' })).toHaveAttribute('href', '/benchmarks/tests');
	});

	it('gives no time left before the first item is graded', async () => {
		const progress = { done: 0, total: 40, outcomes: {}, tier: 'smoke', model: 'm', model_entry: null };
		vi.mocked(api.getTestsStatus).mockResolvedValue({
			...IDLE,
			active: true,
			job: 'run',
			started_at: Date.now(),
			progress
		});
		renderPage();
		expect(await screen.findByText(/0 of 40 items graded/)).not.toHaveTextContent('left');
		expect(screen.getByText('The smoke tier, bare model.')).toBeInTheDocument();
	});

	it('names a running search and links to it, and offers no run meanwhile', async () => {
		vi.mocked(api.getRecentSweeps).mockResolvedValue({
			// A resumed sweep's row still has the verdict its last stop left, and is not the newest.
			sweeps: [
				{ sweep_id: 't-2', verdict: 'adopted', profile: 'ling3' },
				{ sweep_id: 't-1', verdict: 'incomplete', profile: 'qwen4' }
			],
			running: true,
			running_sweep: 't-1'
		});
		vi.mocked(api.getLeaders).mockResolvedValue({ tier: 'standard', leaders: [leader()] });
		renderPage();
		await screen.findByRole('region', { name: 'Tune sweep running on qwen4' });
		expect(screen.getByRole('link', { name: 'See how far it is' })).toHaveAttribute(
			'href',
			'/benchmarks/tune?sweep=t-1'
		);
		expect(screen.queryByRole('link', { name: 'Set up a run' })).toBeNull();
	});

	it('shows a retrieval job with no link, as it has no page yet', async () => {
		vi.mocked(api.getRetrievalStatus).mockResolvedValue({
			active: true,
			job: 'run',
			progress: { stage: 'searching', done: 3, total: 9, setup: 'Today' }
		});
		renderPage();
		const now = await screen.findByRole('region', { name: 'Retrieval running' });
		expect(within(now).getByText('Scoring Today.')).toBeInTheDocument();
		expect(screen.queryByRole('link', { name: 'Open the running job' })).toBeNull();
	});

	it('reads both lists again when a job ends', async () => {
		vi.mocked(api.getTestsStatus).mockResolvedValue({ ...IDLE, active: true, job: 'run' });
		renderPage();
		await screen.findByRole('region', { name: 'Tests running' });
		await waitFor(() => expect(api.getLeaders).toHaveBeenCalledTimes(1));
		client.setQueryData(['tests-status'], { ...IDLE, job: 'run' });
		await waitFor(() => expect(api.getLeaders).toHaveBeenCalledTimes(2));
		expect(api.getRecent).toHaveBeenCalledTimes(2);
	});
});

describe('Overview: leaders', () => {
	it('shows each leader with its interval, its verdict against the next best, and a link to Compare', async () => {
		const pair = { p: 0.001, significant: true, underpowered: false } as api.ComparePair;
		vi.mocked(api.getLeaders).mockResolvedValue({
			tier: 'standard',
			leaders: [
				leader({ pair, next_best: setup({ model: 'qwen4' }) }),
				leader({
					group: 'cloud',
					system: "the entry's",
					leader: setup({ model_entry: 'Cloud coder', config_id: null })
				}),
				leader({ benchmark: 'humanevalplus', system: 'terse@ab12', partial: 1 })
			]
		});
		renderPage();
		const table = await screen.findByRole('region', { name: 'Leaders on standard' });
		const [, first, second, third] = within(table).getAllByRole('row');
		expect(within(first).getByRole('link', { name: 'MBPP+' })).toHaveAttribute(
			'href',
			'/benchmarks/compare?tier=standard'
		);
		expect(first).toHaveTextContent('Local, bare modelc98ef02c · medium effort');
		expect(first).toHaveTextContent('90.0');
		expect(first).toHaveTextContent('100 items');
		expect(within(first).getByText('different')).toBeInTheDocument();
		expect(first).toHaveTextContent('qwen4');
		expect(second).toHaveTextContent('Cloud coder');
		expect(second).not.toHaveTextContent('prompt');
		expect(second).toHaveTextContent('The only one tested');
		expect(third).toHaveTextContent('prompt terse');
		expect(third).toHaveTextContent('The others answered only part of it');
	});

	it('names a next best it has no test for, without a verdict', async () => {
		vi.mocked(api.getLeaders).mockResolvedValue({
			tier: 'standard',
			leaders: [leader({ next_best: setup({ setup: 'qwen4 @ c2', model: 'qwen4' }) })]
		});
		renderPage();
		const row = (await screen.findByRole('link', { name: 'MBPP+' })).closest('tr');
		expect(row).toHaveTextContent('qwen4');
		expect(row).not.toHaveTextContent('The only one tested');
	});

	it('keeps the tier in the address, cheapest first, and reads that tier', async () => {
		const router = renderPage('/benchmarks?tier=smoke');
		await waitFor(() => expect(api.getLeaders).toHaveBeenCalledWith('t', 'smoke'));
		expect(await screen.findByText(/Nothing has been tested on the smoke tier yet/)).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['smoke', 'standard', 'full'])
		);
		fireEvent.click(screen.getByRole('radio', { name: 'full' }));
		await waitFor(() => expect(router.state.location.search).toBe('?tier=full'));
		expect(api.getLeaders).toHaveBeenLastCalledWith('t', 'full');
	});

	it('says so when the leaders cannot be read, and the rest of the page stays', async () => {
		vi.mocked(api.getLeaders).mockRejectedValue('no');
		renderPage();
		expect(await screen.findByText(/Couldn.t load the leaders/)).toBeInTheDocument();
		expect(await screen.findByText('Nothing has finished yet.')).toBeInTheDocument();
	});
});

describe('recentText', () => {
	const at = { ended_at: 1, subject: 's' };
	it('says what each kind came to and opens the page that holds it', () => {
		expect(
			recentText({ ...at, kind: 'tests', id: 'S 1', group: 'cloud', tier: 'smoke', passed: 7, attempted: 11 })
		).toEqual({ result: 'smoke, cloud, as a chat: 7 of 11 passed (64%)', to: '/benchmarks/answers?run=S+1' });
		expect(recentText({ ...at, kind: 'tune', id: 'T', tier: 'smoke', result: 'rejected' })).toEqual({
			result: 'smoke: No change',
			to: '/benchmarks/tune?sweep=T'
		});
		expect(recentText({ ...at, kind: 'prescreen', id: 'P', result: 'stale' })).toEqual({
			result: 'Abandoned',
			to: '/benchmarks/prescreen?sweep=P'
		});
	});

	it('gives a retrieval start its best share found, without a link', () => {
		const run = { ...at, kind: 'retrieval', id: 'R' } as const;
		expect(recentText({ ...run, result: 'done', setups: 1, best_recall_at_5: 0.8 })).toEqual({
			result: '1 setup: found 80.0% in its top 5'
		});
		expect(recentText({ ...run, result: 'done', setups: 4, best_recall_at_5: 1 }).result).toBe(
			'4 setups: the best found 100.0% in its top 5'
		);
		expect(recentText({ ...run, result: 'failed', setups: 2, best_recall_at_5: null }).result).toBe('2 setups: Failed');
	});
});
