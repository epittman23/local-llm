import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { RunPage } from './RunPage';

vi.mock('@/lib/apis/benchmarks', async (importOriginal) => {
	const real = await importOriginal<typeof import('@/lib/apis/benchmarks')>();
	return {
		...real,
		getTestOptions: vi.fn(),
		getDatasets: vi.fn(),
		fetchDatasets: vi.fn(),
		startTestRun: vi.fn(),
		runOneItem: vi.fn(),
		streamTestRun: vi.fn(),
		runSelfcheck: vi.fn(),
		checkServe: vi.fn(),
		getLive: vi.fn()
	};
});

const increments = [
	{ name: 'test5.jsonl', bytes: 557699297, items: 167, first: '2024-09-22', last: '2025-01-04', fetched: false },
	{ name: 'test6.jsonl', bytes: 134303240, items: 175, first: '2025-01-04', last: '2025-04-06', fetched: true }
];

const stream = (events: object[]) => {
	const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
	return [new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }), new AbortController()] as [
		Response,
		AbortController
	];
};

const sse = (events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');

/** A job still running: its events so far, and the stream left open. */
const openStream = (events: object[]) => {
	const body = new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(sse(events)));
		}
	});
	return [new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }), new AbortController()] as [
		Response,
		AbortController
	];
};

/** What the stream answers before any Tests job has run since the backend started. */
const noJob = () =>
	[new Response('{"detail":"Not found"}', { status: 404 }), new AbortController()] as [Response, AbortController];

/** Opening the page finds no job; the stream the next action opens sends `next`. */
const nextStream = (next: [Response, AbortController]) =>
	vi.mocked(api.streamTestRun).mockResolvedValueOnce(noJob()).mockResolvedValueOnce(next);

const renderPage = (url = '/benchmarks/run?as=bare') =>
	render(
		<MemoryRouter initialEntries={[url]}>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<RunPage />
			</QueryClientProvider>
		</MemoryRouter>
	);

/** Datasets is folded at the foot of the page. */
const openDatasets = async () => fireEvent.click(await screen.findByRole('button', { name: /^Datasets/ }));

const serving = () => {
	vi.mocked(api.checkServe).mockResolvedValue({
		port: 8090,
		model: 'qwen3.8-27b',
		profile: 'qwen38',
		running: true,
		ready: true
	});
	vi.mocked(api.getLive).mockResolvedValue({ run: { config_id: 'c98ef02c', model: 'qwen3.8-27b' } });
};

describe('RunPage release-date window', () => {
	beforeEach(() => {
		useAuthStore.setState({ token: 'test-token' });
		vi.mocked(api.streamTestRun)
			.mockReset()
			.mockImplementation(async () => noJob());
		vi.mocked(api.getTestOptions).mockResolvedValue({
			tiers: ['smoke'],
			benchmarks: ['ds1000', 'livecodebench'],
			systems: [],
			windows: { livecodebench: { increments, date_range: ['2025-01-04', '2025-04-06'] } }
		});
		vi.mocked(api.getDatasets).mockResolvedValue([]);
		vi.mocked(api.fetchDatasets).mockResolvedValue({ started: true });
		vi.mocked(api.startTestRun).mockResolvedValue({ started: true });
		serving();
	});

	afterEach(() => {
		vi.clearAllMocks();
		useAuthStore.setState({ token: null });
	});

	it('names every select by its visible label (#987)', async () => {
		renderPage();
		expect(await screen.findByRole('combobox', { name: 'Tier' })).toBeTruthy();
		expect(screen.getByRole('group', { name: 'Benchmarks' })).toBeTruthy();
		expect(screen.getByRole('combobox', { name: 'System prompt' })).toBeTruthy();
		expect(screen.getByRole('combobox', { name: 'Item benchmark' })).toBeTruthy();
	});

	it('sends the window with a run, and shows it and the notes on the stream', async () => {
		nextStream(
			stream([
				{
					type: 'start',
					suite_run_id: 'run-1',
					total: 8,
					skipped: 0,
					window: '2025-01-05..',
					notes: ['livecodebench: the window holds 3 problems, fewer than 8; using all']
				},
				{ type: 'done', passed: 0, attempted: 0, cancelled: false }
			])
		);
		renderPage();
		// Left out until it is asked for, and then it needs a date before anything can start.
		expect(await screen.findByLabelText('DS-1000')).toBeChecked();
		expect(screen.getByLabelText('LiveCodeBench')).not.toBeChecked();
		fireEvent.click(screen.getByLabelText('LiveCodeBench'));
		const from = await screen.findByLabelText('Window from');
		expect(screen.getByText('Fetched problems: 2025-01-04 to 2025-04-06.')).toBeInTheDocument();
		expect(screen.getByText('LiveCodeBench needs a first date.')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Run smoke' })).toBeDisabled();

		fireEvent.change(from, { target: { value: '2025-01-05' } });
		fireEvent.click(await screen.findByRole('button', { name: 'Run smoke' }));

		await waitFor(() =>
			expect(api.startTestRun).toHaveBeenCalledWith('test-token', {
				suite: 'smoke',
				target: 'local',
				benchmarks: ['ds1000', 'livecodebench'],
				window_min: '2025-01-05',
				time_limit_s: 900
			})
		);
		expect(await screen.findByText(/release-date window 2025-01-05\.\./)).toBeInTheDocument();
		expect(screen.getByText(/holds 3 problems, fewer than 8/)).toBeInTheDocument();
	});

	it('names the increment a window still needs, and refuses a window that ends first', async () => {
		renderPage('/benchmarks/run?as=bare&benchmark=livecodebench');
		const from = await screen.findByLabelText('Window from');
		fireEvent.change(from, { target: { value: '2024-12-01' } });
		expect(screen.getByText('These dates need test5.jsonl: fetch it under Datasets first.')).toBeInTheDocument();

		fireEvent.change(screen.getByLabelText(/Window to/), { target: { value: '2024-11-01' } });
		expect(screen.getByText('The window ends before it starts.')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Run smoke' })).toBeDisabled();
	});

	it('fetches the increments ticked', async () => {
		nextStream(stream([{ type: 'done', cancelled: false }]));
		renderPage();
		await openDatasets();
		const box = await screen.findByLabelText(/test5\.jsonl: 167 problems, 2024-09-22 to 2025-01-04, 532 MiB/);
		fireEvent.click(box);
		fireEvent.click(screen.getByRole('button', { name: 'Fetch 1 increment · 532 MiB' }));
		await waitFor(() => expect(api.fetchDatasets).toHaveBeenCalledWith('test-token', { increments: ['test5.jsonl'] }));

		fireEvent.click(box);
		expect(screen.getByLabelText(/test6\.jsonl: .* \(fetched\)/)).toBeInTheDocument();
	});
});

describe('RunPage datasets and item result', () => {
	beforeEach(() => {
		useAuthStore.setState({ token: 'test-token' });
		vi.mocked(api.streamTestRun)
			.mockReset()
			.mockImplementation(async () => noJob());
		serving();
		vi.mocked(api.getTestOptions).mockResolvedValue({
			tiers: ['smoke'],
			benchmarks: ['ds1000'],
			systems: []
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
		useAuthStore.setState({ token: null });
	});

	it('shows why a dataset calibration no longer applies, in the warning colour', async () => {
		vi.mocked(api.getDatasets).mockResolvedValue([
			{
				benchmark: 'ds1000',
				name: 'DS-1000',
				fetched: true,
				vendored: true,
				n_items: 1000,
				revision: 'abc123',
				fetched_at: null,
				calibrated_at: null,
				n_checked: null,
				n_ungradeable: null,
				calibration_stale: 'the file changed since it was calibrated'
			},
			{
				benchmark: 'humaneval',
				name: 'HumanEval+',
				fetched: true,
				vendored: true,
				n_items: 164,
				revision: 'def456',
				fetched_at: null,
				calibrated_at: null,
				n_checked: 164,
				n_ungradeable: 4,
				calibration_stale: ''
			}
		]);
		renderPage();
		await openDatasets();
		const table = await screen.findByRole('region', { name: 'Dataset status' });
		const stale = await within(table).findByText('the file changed since it was calibrated');
		expect(stale.className).toContain('text-warning');
		expect(within(table).getByText('160/164 gradeable').className).not.toContain('text-warning');
		// DAT-6: below sm the same facts are label and value pairs, one block per dataset (the table is hidden there).
		const blocks = screen.getByRole('list', { name: 'Dataset status' });
		expect(blocks.className).toContain('sm:hidden');
		expect(table.closest('.hidden.sm\\:block')).not.toBeNull();
		const ds1000 = within(blocks).getAllByRole('listitem')[0];
		expect(within(ds1000).getByText('DS-1000')).toBeInTheDocument();
		expect(within(ds1000).getByText('Revision').nextElementSibling?.textContent).toBe('abc123');
		expect(within(ds1000).getByText('Items').nextElementSibling?.textContent).toBe('1000');
		expect(within(ds1000).getByText('the file changed since it was calibrated').className).toContain('text-warning');
	});

	it('shows a single item result with the suites that leave it out', async () => {
		vi.mocked(api.getDatasets).mockResolvedValue([]);
		vi.mocked(api.runOneItem).mockResolvedValue({ started: true });
		nextStream(
			stream([
				{
					type: 'result',
					benchmark: 'ds1000',
					item_id: 'Pandas/1',
					outcome: 'passed',
					wall_ms: 1500,
					excluded: 'smoke',
					content: 'print(1)'
				},
				{ type: 'done', passed: 1, attempted: 1, cancelled: false }
			])
		);
		renderPage();
		fireEvent.change(await screen.findByLabelText('Item id'), { target: { value: 'Pandas/1' } });
		fireEvent.click(await screen.findByRole('button', { name: 'Run item' }));
		const result = await screen.findByTestId('item-result');
		expect(result.textContent).toContain('ds1000/Pandas/1');
		expect(result.textContent).toContain('1.5 s');
		expect(screen.getByText('A suite here leaves this item out: smoke').className).toContain('text-warning');
		expect(screen.getByText('print(1)')).toBeInTheDocument();
	});
});

describe('RunPage target, tiers, progress and datasets (#918, #938, #1047, #1048)', () => {
	beforeEach(() => {
		useAuthStore.setState({ token: 'test-token' });
		vi.mocked(api.streamTestRun)
			.mockReset()
			.mockImplementation(async () => noJob());
		vi.mocked(api.getTestOptions).mockResolvedValue({
			tiers: ['full', 'smoke', 'standard'],
			benchmarks: ['humanevalplus', 'mbppplus'],
			systems: ['assistant']
		});
		vi.mocked(api.getDatasets).mockResolvedValue([
			{
				benchmark: 'humanevalplus',
				name: 'HumanEval+',
				fetched: true,
				vendored: true,
				n_items: 164,
				revision: 'v0.1.10',
				fetched_at: null,
				calibrated_at: null,
				n_checked: null,
				n_ungradeable: null,
				calibration_stale: 'not calibrated yet'
			}
		]);
		vi.mocked(api.startTestRun).mockResolvedValue({ started: true });
		vi.mocked(api.fetchDatasets).mockResolvedValue({ started: true });
	});

	afterEach(() => {
		vi.clearAllMocks();
		useAuthStore.setState({ token: null });
	});

	it('orders the tiers by cost, opens on smoke and names it on Run (B-D1)', async () => {
		serving();
		renderPage();
		const run = await screen.findByRole('button', { name: 'Run smoke' });
		expect(run).toBeEnabled();
		expect(screen.getByRole('combobox', { name: 'Tier' }).textContent).toContain('smoke · 8 items per benchmark');
	});

	it('reads the tier, benchmark and system prompt from the address (NAV-1)', async () => {
		serving();
		renderPage('/benchmarks/tests?tier=standard&benchmark=mbppplus&system=assistant');
		fireEvent.click(await screen.findByRole('button', { name: 'Run standard' }));
		await waitFor(() =>
			expect(api.startTestRun).toHaveBeenCalledWith('test-token', {
				suite: 'standard',
				target: 'local',
				benchmarks: ['mbppplus'],
				system: 'assistant',
				time_limit_s: 900
			})
		);
	});

	it('names the served model a bare run measures, and holds nothing', async () => {
		serving();
		renderPage();
		expect(await screen.findByText('qwen38, the served model')).toBeInTheDocument();
		// The section's own line above the page links to Server; the page only does when something is in the way.
		expect(screen.queryByRole('link', { name: 'Open Server' })).toBeNull();
		expect(await screen.findByRole('button', { name: 'Run smoke' })).toBeEnabled();
	});

	it('says nothing is served and holds Run and Run item, but not the reference check', async () => {
		vi.mocked(api.checkServe).mockResolvedValue({
			port: 8090,
			model: 'qwen3.8-27b',
			profile: 'qwen38',
			running: false,
			ready: false
		});
		vi.mocked(api.getLive).mockResolvedValue({ run: null });
		renderPage();
		expect(await screen.findByText('No local model is served')).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Open Server' }).getAttribute('href')).toBe('/server');
		const run = await screen.findByRole('button', { name: 'Run smoke' });
		expect(run).toBeDisabled();
		expect(run).toHaveAccessibleDescription(/No local model is served/);
		fireEvent.change(screen.getByLabelText('Item id'), { target: { value: 'HumanEval/1' } });
		expect(screen.getByRole('button', { name: 'Run item' })).toBeDisabled();
		// B-D11 holds Run only: the reference check asks no model.
		await openDatasets();
		expect(screen.getByRole('button', { name: 'Check reference solutions' })).toBeEnabled();
	});

	it('shows a failure to start beside Run (FBK-1)', async () => {
		serving();
		vi.mocked(api.startTestRun).mockRejectedValue('a run is already in progress');
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Run smoke' }));
		expect((await screen.findByRole('alert')).textContent).toBe("Couldn't start the run: a run is already in progress");
	});

	it('marks a vendored dataset and offers selfcheck where the calibration is missing', async () => {
		serving();
		vi.mocked(api.runSelfcheck).mockResolvedValue({ started: true });
		nextStream(stream([]));
		renderPage();
		await openDatasets();
		const table = await screen.findByRole('region', { name: 'Dataset status' });
		expect(await within(table).findByText('In the repository')).toBeInTheDocument();
		fireEvent.click(within(table).getByRole('button', { name: 'Check now' }));
		await waitFor(() => expect(api.runSelfcheck).toHaveBeenCalled());
	});

	it('refetches only after a confirmation that names the action (ACT-2, ACT-3)', async () => {
		serving();
		nextStream(stream([]));
		renderPage();
		await openDatasets();
		fireEvent.click(await screen.findByRole('button', { name: 'Refetch datasets' }));
		expect(await screen.findByText('Refetch every dataset?')).toBeInTheDocument();
		expect(api.fetchDatasets).not.toHaveBeenCalled();
		const buttons = screen.getAllByRole('button', { name: 'Refetch datasets' });
		fireEvent.click(buttons[buttons.length - 1]);
		await waitFor(() => expect(api.fetchDatasets).toHaveBeenCalledWith('test-token', { force: true }));
	});

	it('follows a run with a progress bar, counts, a link to Answers and a failures-only view', async () => {
		serving();
		nextStream(
			stream([
				{ type: 'start', suite_run_id: 'smoke-1', total: 4, skipped: 0 },
				{
					type: 'item',
					benchmark: 'humanevalplus',
					item_id: 'HumanEval/0',
					outcome: 'pass',
					i: 1,
					total: 4,
					passed: 1,
					attempted: 1
				},
				{
					type: 'item',
					benchmark: 'humanevalplus',
					item_id: 'HumanEval/1',
					outcome: 'fail_assert',
					reason: 'assert add(2, 2) == 4',
					i: 2,
					total: 4,
					passed: 1,
					attempted: 2
				},
				{ type: 'done', passed: 1, attempted: 2, cancelled: true }
			])
		);
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Run smoke' }));
		const bar = await screen.findByRole('progressbar', { name: 'Run progress' });
		await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('2'));
		expect(bar.getAttribute('aria-valuetext')).toBe('2 of 4 items');
		// One pass rate, skipped items left out.
		expect(screen.getByText(/2 of 4 items · 1 of 2 passed \(50%\)/)).toBeInTheDocument();
		expect(screen.getByText('Stopped')).toBeInTheDocument();
		// Ended, it stays above the forms, which are back.
		expect(screen.getByRole('button', { name: 'Run smoke' })).toBeEnabled();
		expect(screen.getByRole('link', { name: 'Open in Answers' }).getAttribute('href')).toBe(
			'/benchmarks/answers?run=smoke-1'
		);
		const log = screen.getByRole('region', { name: 'Latest answers' });
		expect(log.textContent).toContain('assert add(2, 2) == 4');
		expect(log.textContent).toContain('passed');
		fireEvent.click(screen.getByLabelText('Show failures only'));
		expect(log.textContent).not.toContain('HumanEval/0');
		expect(log.textContent).toContain('HumanEval/1');
	});

	it('treats a wrong answer and no answer as failures in the failures-only view (MATH-500)', async () => {
		serving();
		const item = (n: number, outcome: string, reason: string, i: number, passed: number) => ({
			type: 'item',
			benchmark: 'math500',
			item_id: `test/algebra/${n}.json`,
			outcome,
			reason,
			i,
			total: 3,
			passed,
			attempted: i
		});
		nextStream(
			stream([
				{ type: 'start', suite_run_id: 'smoke-3', total: 3, skipped: 0 },
				item(1, 'pass', '', 1, 1),
				item(2, 'fail_answer', 'answered 4, expected 3', 2, 1),
				item(3, 'no_answer', 'no \\boxed{} answer in the response', 3, 1),
				{ type: 'done', passed: 1, attempted: 3, cancelled: false }
			])
		);
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Run smoke' }));
		const log = await screen.findByRole('region', { name: 'Latest answers' });
		await waitFor(() => expect(log.textContent).toContain('no answer'));
		expect(log.textContent).toContain('wrong answer');
		fireEvent.click(screen.getByLabelText('Show failures only'));
		expect(log.textContent).not.toContain('test/algebra/1.json');
		expect(log.textContent).toContain('test/algebra/2.json');
		expect(log.textContent).toContain('test/algebra/3.json');
	});

	it('treats out of time and out of context as failures in the failures-only view', async () => {
		serving();
		const item = (n: number, outcome: string, reason: string, i: number) => ({
			type: 'item',
			benchmark: 'humanevalplus',
			item_id: `HumanEval/${n}`,
			outcome,
			reason,
			i,
			total: 3,
			passed: 1,
			attempted: i
		});
		nextStream(
			stream([
				{ type: 'start', suite_run_id: 'smoke-4', total: 3, skipped: 0 },
				item(1, 'pass', '', 1),
				item(2, 'timeout', 'no complete answer within the time limit of 15 min', 2),
				item(3, 'context_limit', 'the answer was cut off at the context window after 65,000 tokens', 3),
				{ type: 'done', passed: 1, attempted: 3, cancelled: false }
			])
		);
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Run smoke' }));
		const log = await screen.findByRole('region', { name: 'Latest answers' });
		await waitFor(() => expect(log.textContent).toContain('out of context'));
		expect(log.textContent).toContain('out of time');
		fireEvent.click(screen.getByLabelText('Show failures only'));
		expect(log.textContent).not.toContain('HumanEval/1');
		expect(log.textContent).toContain('HumanEval/2');
		expect(log.textContent).toContain('HumanEval/3');
	});

	it('sends the time limit per item in seconds with a run', async () => {
		serving();
		renderPage();
		const limit = await screen.findByRole('textbox', { name: 'Time limit per item (minutes)' });
		expect(limit).toHaveValue('15');
		fireEvent.change(limit, { target: { value: '60' } });
		fireEvent.click(screen.getByRole('button', { name: 'Run smoke' }));
		await waitFor(() =>
			expect(api.startTestRun).toHaveBeenCalledWith('test-token', {
				suite: 'smoke',
				target: 'local',
				benchmarks: ['humanevalplus', 'mbppplus'],
				time_limit_s: 3600
			})
		);
	});

	it('sends the time limit per item with one item too', async () => {
		serving();
		vi.mocked(api.runOneItem).mockResolvedValue({ started: true });
		renderPage();
		fireEvent.change(await screen.findByRole('textbox', { name: 'Time limit per item (minutes)' }), {
			target: { value: '5' }
		});
		fireEvent.change(screen.getByRole('textbox', { name: 'Item id' }), { target: { value: 'HumanEval/0' } });
		await waitFor(() => expect(screen.getByRole('button', { name: 'Run item' })).toBeEnabled());
		fireEvent.click(screen.getByRole('button', { name: 'Run item' }));
		await waitFor(() =>
			expect(api.runOneItem).toHaveBeenCalledWith('test-token', {
				benchmark: 'humanevalplus',
				item_id: 'HumanEval/0',
				target: 'local',
				time_limit_s: 300
			})
		);
	});

	it('says what is wrong with a time limit under the field and starts nothing (FRM-2)', async () => {
		serving();
		renderPage();
		const limit = await screen.findByRole('textbox', { name: 'Time limit per item (minutes)' });
		fireEvent.change(limit, { target: { value: '0' } });
		fireEvent.click(screen.getByRole('button', { name: 'Run smoke' }));
		expect(await screen.findByText('Enter a whole number of minutes from 1 to 240.')).toBeInTheDocument();
		expect(limit).toHaveAttribute('aria-invalid', 'true');
		expect(limit).toHaveFocus();
		expect(api.startTestRun).not.toHaveBeenCalled();
		fireEvent.change(limit, { target: { value: '30' } });
		expect(screen.queryByText('Enter a whole number of minutes from 1 to 240.')).toBeNull();
	});

	it('counts a skipped item as done and numbers it in the log, but leaves it out of the pass rate', async () => {
		serving();
		// The server's shapes (routers/benchmarks/tests.py): `i` and `attempted` leave the skipped item out.
		const item = (n: number, outcome: string, i: number, passed: number) => ({
			type: 'item',
			benchmark: 'humanevalplus',
			item_id: `HumanEval/${n}`,
			outcome,
			reason: outcome === 'fail_assert' ? 'assert f(1) == 2' : '',
			i,
			total: 4,
			passed,
			attempted: i
		});
		nextStream(
			stream([
				{ type: 'start', suite_run_id: 'smoke-2', total: 4, skipped: 0 },
				item(0, 'pass', 1, 1),
				item(1, 'skipped', 1, 1),
				item(2, 'fail_assert', 2, 1),
				item(3, 'pass', 3, 2),
				{ type: 'done', passed: 2, attempted: 3, cancelled: false }
			])
		);
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Run smoke' }));
		const bar = await screen.findByRole('progressbar', { name: 'Run progress' });
		await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('4'));
		expect(bar.getAttribute('aria-valuetext')).toBe('4 of 4 items');
		expect(screen.getByText(/4 of 4 items · 2 of 3 passed \(67%\) · 1 skipped, not counted/)).toBeInTheDocument();
		expect(screen.getByText('Finished')).toBeInTheDocument();
		// Newest first, and every row its own number, the skipped one included.
		const log = screen.getByRole('region', { name: 'Latest answers' });
		const numbers = () => [...log.querySelectorAll('tbody td:first-child')].map((el) => el.textContent);
		expect(numbers()).toEqual(['4', '3', '2', '1']);
		// Failures only keeps each failure's own number.
		fireEvent.click(screen.getByLabelText('Show failures only'));
		expect(numbers()).toEqual(['3']);
	});
});

describe('RunPage picks the job back up when it is opened again', () => {
	const job = { type: 'job', job: 'run', started_at: Date.now() - 65_000 };
	const start = { type: 'start', suite_run_id: 'smoke-1', total: 4, skipped: 0 };
	const item = {
		type: 'item',
		benchmark: 'humanevalplus',
		item_id: 'HumanEval/0',
		outcome: 'pass',
		i: 1,
		total: 4,
		passed: 1,
		attempted: 1
	};

	beforeEach(() => {
		useAuthStore.setState({ token: 'test-token' });
		vi.mocked(api.streamTestRun)
			.mockReset()
			.mockImplementation(async () => noJob());
		vi.mocked(api.getTestOptions).mockResolvedValue({ tiers: ['smoke'], benchmarks: ['humanevalplus'], systems: [] });
		vi.mocked(api.getDatasets).mockResolvedValue([]);
		vi.mocked(api.startTestRun).mockResolvedValue({ started: true });
		serving();
	});

	afterEach(() => {
		vi.clearAllMocks();
		useAuthStore.setState({ token: null });
	});

	it('shows the running job again after navigating away and back', async () => {
		vi.mocked(api.streamTestRun)
			.mockResolvedValueOnce(noJob())
			.mockResolvedValueOnce(openStream([job, start, item]))
			.mockResolvedValueOnce(openStream([job, start, item]));
		render(
			<MemoryRouter initialEntries={['/benchmarks/run?as=bare']}>
				<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
					<Routes>
						<Route
							path="/benchmarks/run"
							element={
								<>
									<Link to="/server">Leave</Link>
									<RunPage />
								</>
							}
						/>
						<Route path="/server" element={<Link to="/benchmarks/run?as=bare">Back to Run</Link>} />
					</Routes>
				</QueryClientProvider>
			</MemoryRouter>
		);
		fireEvent.click(await screen.findByRole('button', { name: 'Run smoke' }));
		await waitFor(() =>
			expect(screen.getByRole('progressbar', { name: 'Run progress' }).getAttribute('aria-valuenow')).toBe('1')
		);

		fireEvent.click(screen.getByRole('link', { name: 'Leave' }));
		fireEvent.click(await screen.findByRole('link', { name: 'Back to Run' }));

		const bar = await screen.findByRole('progressbar', { name: 'Run progress' });
		expect(bar.getAttribute('aria-valuetext')).toBe('1 of 4 items');
		expect(screen.getByRole('region', { name: 'Latest answers' }).textContent).toContain('HumanEval/0');
		// Still running: the run takes the place of the forms, Stop is on, and the elapsed time counts from the job's start, not from coming back.
		expect(screen.queryByRole('button', { name: 'Run smoke' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Stop tests' })).toBeEnabled();
		expect(screen.getByText(/1 min \d+ s elapsed/)).toBeInTheDocument();
		expect(api.streamTestRun).toHaveBeenCalledTimes(3);
	});

	it('shows the last finished job on opening, with the time it took', async () => {
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(
			stream([
				{ type: 'job', job: 'selfcheck', started_at: 1_000_000 },
				{ type: 'start', total: 1, skipped: 0 },
				{ type: 'progress', benchmark: 'humanevalplus', message: 'checking', total: 1 },
				{
					type: 'reference',
					benchmark: 'humanevalplus',
					item_id: 'HumanEval/0',
					outcome: 'pass',
					i: 1,
					total: 1,
					passed: 1
				},
				{ type: 'done', cancelled: false, ended_at: 1_090_000 }
			])
		);
		renderPage();
		// The job header says it was a selfcheck, so the page labels it as one.
		const bar = await screen.findByRole('progressbar', { name: 'Self-check progress' });
		expect(bar.getAttribute('aria-valuetext')).toBe('1 of 1 items');
		expect(screen.getByText(/1 of 1 reference solutions pass/)).toBeInTheDocument();
		expect(screen.getByText(/1 min 30 s elapsed/)).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull();
		expect(await screen.findByRole('button', { name: 'Run smoke' })).toBeEnabled();
	});

	it('keeps the job it opened on out of a run started before that replay arrived', async () => {
		let answerAttach: (value: [Response, AbortController]) => void = () => {};
		let answerRun: (value: { started: boolean }) => void = () => {};
		vi.mocked(api.startTestRun).mockReturnValueOnce(
			new Promise((resolve) => {
				answerRun = resolve;
			})
		);
		vi.mocked(api.streamTestRun)
			.mockReturnValueOnce(
				new Promise((resolve) => {
					answerAttach = resolve;
				})
			)
			.mockResolvedValueOnce(stream([start, item]));
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Run smoke' }));
		// While Run's request is out, the opening request answers with the selfcheck that ran before.
		answerAttach(
			stream([
				{ type: 'job', job: 'selfcheck', started_at: 1_000_000 },
				{ type: 'start', total: 1, skipped: 0 },
				{ type: 'reference', benchmark: 'mbppplus', item_id: 'Mbpp/2', outcome: 'pass', i: 1, total: 1, passed: 1 },
				{ type: 'done', cancelled: false, ended_at: 1_090_000 }
			])
		);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(screen.queryByRole('progressbar', { name: 'Self-check progress' })).toBeNull();
		answerRun({ started: true });
		const bar = await screen.findByRole('progressbar', { name: 'Run progress' });
		await waitFor(() => expect(bar.getAttribute('aria-valuetext')).toBe('1 of 4 items'));
		expect(screen.getByRole('region', { name: 'Latest answers' }).textContent).not.toContain('Mbpp/2');
	});

	it('stays empty and idle when no job has run', async () => {
		renderPage();
		expect(await screen.findByRole('button', { name: 'Run smoke' })).toBeEnabled();
		await waitFor(() => expect(api.streamTestRun).toHaveBeenCalledTimes(1));
		expect(screen.queryByRole('progressbar', { name: 'Run progress' })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull();
	});
});

describe('RunPage selfcheck progress', () => {
	beforeEach(() => {
		useAuthStore.setState({ token: 'test-token' });
		vi.mocked(api.streamTestRun)
			.mockReset()
			.mockImplementation(async () => noJob());
		vi.mocked(api.getTestOptions).mockResolvedValue({
			tiers: ['smoke'],
			benchmarks: ['ds1000', 'mbppplus'],
			systems: []
		});
		vi.mocked(api.getDatasets).mockResolvedValue([]);
		serving();
	});

	afterEach(() => {
		vi.clearAllMocks();
		useAuthStore.setState({ token: null });
	});

	it('counts every benchmark it checks against the one total the server sends (1553 of 378 items before)', async () => {
		const reference = (benchmark: string, n: number, i: number, total: number, passed: number) => ({
			type: 'reference',
			benchmark,
			item_id: `${benchmark}/${n}`,
			outcome: 'pass',
			i,
			total,
			passed
		});
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(
			openStream([
				{ type: 'job', job: 'selfcheck', started_at: Date.now() },
				{ type: 'start', total: 5, skipped: 0 },
				{ type: 'progress', benchmark: 'ds1000', message: 'checking', total: 3 },
				reference('ds1000', 1, 1, 3, 1),
				reference('ds1000', 2, 2, 3, 2),
				reference('ds1000', 3, 3, 3, 3),
				{ type: 'calibrated', benchmark: 'ds1000', n_checked: 3, n_ungradeable: 0 },
				{ type: 'progress', benchmark: 'mbppplus', message: 'checking', total: 2 },
				reference('mbppplus', 1, 1, 2, 1)
			])
		);
		renderPage();
		const bar = await screen.findByRole('progressbar', { name: 'Self-check progress' });
		await waitFor(() => expect(bar.getAttribute('aria-valuetext')).toBe('4 of 5 items'));
		expect(bar.getAttribute('aria-valuemax')).toBe('5');
		expect(screen.getByText(/4 of 5 items · 4 of 4 reference solutions pass/)).toBeInTheDocument();
		// A selfcheck records no suite run, so there is nothing to open in Answers.
		expect(screen.queryByRole('link', { name: 'Open in Answers' })).toBeNull();
	});
});
