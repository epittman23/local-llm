import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { type ChatModel, useModels } from '@/routes/chat/useModels';
import { RunPage, ToRunPage } from './RunPage';

vi.mock('@/routes/chat/useModels', () => ({ useModels: vi.fn() }));
vi.mock('@/lib/apis/benchmarks', async (importOriginal) => {
	const real = await importOriginal<typeof import('@/lib/apis/benchmarks')>();
	const stubbed = ['getTestOptions', 'getDatasets', 'startTestRun', 'runOneItem', 'streamTestRun', 'cancelTestRun'];
	const status = ['checkServe', 'getLive', 'getLiveStatus', 'getRecentSweeps', 'getPrescreenSweeps'];
	const others = ['getTestsStatus', 'getRetrievalStatus'];
	return { ...real, ...Object.fromEntries([...stubbed, ...status, ...others].map((name) => [name, vi.fn()])) };
});

const local = (name: string, profile: string): ChatModel => ({
	id: name.toLowerCase(),
	name,
	preset: true,
	info: { base_model_id: `${profile}-alias` },
	local: { profile, alias: `${profile}-alias`, served: false }
});
const LING = local('Ling', 'ling3');
const QWEN = local('Qwen', 'qwen4');
const CLOUD: ChatModel = { id: 'maths', name: 'Maths', preset: true, info: { base_model_id: 'qwen/qwen3.6-27b' } };

type Streamed = Awaited<ReturnType<typeof api.streamTestRun>>;
const noJob = (): Streamed => [new Response('{}', { status: 404 }), new AbortController()];
/** A job's events; `open` leaves the stream as a running job's is. */
const streamOf = (events: object[], open = false): Streamed => {
	const body = new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')));
			if (!open) controller.close();
		}
	});
	return [new Response(body), new AbortController()];
};
/** The header the server sends for a run (routers/benchmarks/tests.py, `_asked`). */
const header = (more: object = {}) => ({
	type: 'job',
	job: 'run',
	started_at: Date.now(),
	model_entry: 'ling',
	target: 'local',
	system: null,
	time_limit_s: 900,
	tier: 'smoke',
	benchmarks: ['math500'],
	...more
});

const serve = (profile: string | null, ready = true) =>
	vi.mocked(api.checkServe).mockResolvedValue({
		port: 8090,
		model: profile && `${profile}-alias`,
		profile,
		running: profile !== null,
		ready: profile !== null && ready
	});

const Address = () => {
	const { pathname, search } = useLocation();
	return <output aria-label="address">{pathname + search}</output>;
};
const renderPage = (url = '/benchmarks/run') =>
	render(
		<MemoryRouter initialEntries={[url]}>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<Address />
				<Routes>
					<Route path="/benchmarks/run" element={<RunPage />} />
					<Route path="/benchmarks/tests" element={<ToRunPage />} />
				</Routes>
			</QueryClientProvider>
		</MemoryRouter>
	);
const models = (...list: ChatModel[]) =>
	vi.mocked(useModels).mockReturnValue({ models: list, loaded: true, failed: false });

beforeEach(() => {
	useAuthStore.setState({ token: 'test-token' });
	vi.mocked(api.streamTestRun)
		.mockReset()
		.mockImplementation(async () => noJob());
	vi.mocked(api.getTestOptions).mockResolvedValue({
		tiers: ['smoke'],
		benchmarks: ['math500', 'mmlu-stats'],
		systems: ['assistant']
	});
	vi.mocked(api.getDatasets).mockResolvedValue([]);
	vi.mocked(api.getLive).mockResolvedValue({ run: null });
	vi.mocked(api.getRecentSweeps).mockResolvedValue([]);
	vi.mocked(api.getPrescreenSweeps).mockResolvedValue([]);
	vi.mocked(api.startTestRun).mockResolvedValue({ started: true });
	vi.mocked(api.runOneItem).mockResolvedValue({ started: true });
	models(CLOUD, LING, QWEN);
	serve('qwen4');
});
afterEach(() => {
	vi.clearAllMocks();
	useAuthStore.setState({ token: null });
});

const runButton = () => screen.findByRole('button', { name: 'Run smoke' });

describe('Run answers as a chat', () => {
	it('opens on the entry whose model is served, and sends it with where it runs', async () => {
		renderPage();
		await waitFor(async () => expect(await runButton()).toBeEnabled());
		expect(screen.getByRole('radio', { name: 'Chat' })).toBeChecked();
		expect(screen.getByRole('combobox', { name: 'Model entry' })).toHaveTextContent('Qwen · Local');
		expect(screen.getByText('This machine')).toBeInTheDocument();
		fireEvent.click(screen.getByLabelText('MMLU statistics'));
		fireEvent.click(await runButton());
		await waitFor(() =>
			expect(api.startTestRun).toHaveBeenCalledWith('test-token', {
				suite: 'smoke',
				benchmarks: ['math500'],
				time_limit_s: 900,
				target: 'local',
				harness_model: 'qwen'
			})
		);
	});

	it('names the profile an entry needs and opens Server on it', async () => {
		renderPage('/benchmarks/run?entry=ling');
		expect(await screen.findByText('Ling is not the served model')).toBeInTheDocument();
		expect(screen.getByText('Server is serving qwen4; this entry needs the ling3 profile.')).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Open Server' })).toHaveAttribute('href', '/server?profile=ling3');
		expect(await runButton()).toBeDisabled();
	});

	it('never chooses a cloud entry, and starts its run only after saying that it is paid for', async () => {
		models(CLOUD);
		const { unmount } = renderPage();
		expect(await screen.findByText('No model entry is chosen')).toBeInTheDocument();
		expect(await runButton()).toBeDisabled();
		unmount();

		serve(null);
		renderPage('/benchmarks/run?entry=maths');
		await waitFor(async () => expect(await runButton()).toBeEnabled());
		expect(screen.getByText(/^Paid\./)).toBeInTheDocument();
		fireEvent.click(await runButton());
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog).toHaveTextContent('Run smoke on Maths?');
		expect(dialog).toHaveTextContent('8 items per benchmark from 2 benchmarks');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(api.startTestRun).not.toHaveBeenCalled();

		fireEvent.click(await runButton());
		fireEvent.click(await screen.findByRole('button', { name: 'Start paid run' }));
		await waitFor(() =>
			expect(api.startTestRun).toHaveBeenCalledWith(
				'test-token',
				expect.objectContaining({ target: 'cloud', harness_model: 'maths' })
			)
		);
	});

	it('leaves it to the server when what is served cannot be read, and still asks for an entry', async () => {
		vi.mocked(api.checkServe).mockRejectedValue('bad gateway');
		const { unmount } = renderPage();
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't tell what is being served: bad gateway");
		await waitFor(async () => expect(await runButton()).toBeEnabled());
		expect(screen.getByRole('combobox', { name: 'Model entry' })).toHaveTextContent('Ling · Local');
		unmount();
		models();
		renderPage();
		expect(await screen.findByText('No model entry is chosen')).toBeInTheDocument();
		expect(await runButton()).toBeDisabled();
	});

	it('asks one item through the entry too', async () => {
		renderPage();
		fireEvent.change(await screen.findByLabelText('Item id'), { target: { value: 'test/algebra/1.json' } });
		await waitFor(() => expect(screen.getByRole('button', { name: 'Run item' })).toBeEnabled());
		fireEvent.click(screen.getByRole('button', { name: 'Run item' }));
		await waitFor(() =>
			expect(api.runOneItem).toHaveBeenCalledWith('test-token', {
				benchmark: 'math500',
				item_id: 'test/algebra/1.json',
				time_limit_s: 900,
				target: 'local',
				harness_model: 'qwen'
			})
		);
	});

	it('opens an old link that names a system prompt as the bare run it was', async () => {
		renderPage('/benchmarks/tests?tier=smoke&benchmark=math500&system=assistant');
		expect(await screen.findByRole('radio', { name: 'Bare model' })).toBeChecked();
		expect(screen.getByLabelText('address')).toHaveTextContent(
			'/benchmarks/run?tier=smoke&benchmark=math500&system=assistant'
		);
		// Back to a chat drops the prompt: an entry brings its own, and the server refuses a second.
		fireEvent.click(screen.getByRole('radio', { name: 'Chat' }));
		await waitFor(() => expect(screen.getByLabelText('address')).not.toHaveTextContent('system'));
		await waitFor(async () => expect(await runButton()).toBeEnabled());
		fireEvent.click(await runButton());
		await waitFor(() => expect(api.startTestRun).toHaveBeenCalled());
		expect(vi.mocked(api.startTestRun).mock.calls[0][1]).not.toHaveProperty('system');
	});
});

describe('Run while a job goes on', () => {
	it('takes the place of the forms, and names the run before its items are ready', async () => {
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(streamOf([header()], true));
		renderPage();
		const panel = await screen.findByRole('region', { name: 'Tests on Ling' });
		expect(panel).toHaveTextContent('As a chat, on this machine. smoke · MATH-500 · 15 min per item.');
		expect(panel).toHaveTextContent('Preparing the items…');
		expect(screen.queryByRole('region', { name: 'What answers' })).toBeNull();
		expect(screen.queryByRole('region', { name: 'One item' })).toBeNull();
		fireEvent.click(within(panel).getByRole('button', { name: 'Stop tests' }));
		await waitFor(() => expect(api.cancelTestRun).toHaveBeenCalled());
	});

	it('shows the item being answered, the outcomes, and what each answer took', async () => {
		const item = { type: 'item', benchmark: 'math500', total: 3, at: Date.now() };
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(
			streamOf(
				[
					header(),
					{ type: 'start', suite_run_id: 'S1', total: 3, skipped: 1270 },
					{ ...item, item_id: 'a', outcome: 'pass', wall_ms: 1500, tool_calls: 2, i: 1, passed: 1, attempted: 1 },
					{ ...item, item_id: 'b', outcome: 'timeout', wall_ms: 900_000, tool_calls: 0, i: 2, passed: 1, attempted: 2 },
					{ type: 'asking', benchmark: 'math500', item_id: 'c', at: Date.now() - 65_000 }
				],
				true
			)
		);
		renderPage();
		expect(await screen.findByText(/Now answering/)).toHaveTextContent(/Now answering c, for 1 min \d+ s\./);
		// Problems a benchmark leaves out (another library's, mostly) are not items of this run.
		expect(screen.getByText(/2 of 3 items/)).not.toHaveTextContent('skipped');
		expect(screen.queryByText(/1,?270/)).not.toBeInTheDocument();
		const counts = screen.getByRole('list', { name: 'Graded so far' });
		expect(
			within(counts)
				.getAllByRole('listitem')
				.map((li) => li.textContent)
		).toEqual(['passed1', 'out of time1']);
		const rows = within(screen.getByRole('region', { name: 'Latest answers' })).getAllByRole('row');
		expect(rows.map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
			['#', 'Item', 'Outcome', 'Tool calls', 'Time, s'],
			['2', 'bMATH-500', 'out of time', '0', '900'],
			['1', 'aMATH-500', 'passed', '2', '1.5']
		]);
	});

	it('keeps why a run was refused on the page when the forms come back', async () => {
		const refusal = 'not recorded: the sandbox is not ready';
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(streamOf([header(), { type: 'error', message: refusal }]));
		renderPage();
		expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
		expect(screen.getByRole('region', { name: 'Last run, on Ling' })).toBeInTheDocument();
		await waitFor(async () => expect(await runButton()).toBeEnabled());
	});

	it('keeps what was filled in through a refused start and through a run', async () => {
		vi.mocked(api.startTestRun).mockRejectedValueOnce('a tune sweep is running');
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /^Advanced/ }));
		fireEvent.change(screen.getByLabelText(/^Slice/), { target: { value: '0:10' } });
		await waitFor(async () => expect(await runButton()).toBeEnabled());
		fireEvent.click(await runButton());
		expect(await screen.findByText(/a tune sweep is running/)).toBeInTheDocument();
		expect(screen.getByLabelText(/^Slice/)).toHaveValue('0:10');

		// The retry asks for the same ten items, and so does the run after it.
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(streamOf([header(), { type: 'done', cancelled: false }]));
		await waitFor(async () => expect(await runButton()).toBeEnabled());
		fireEvent.click(await runButton());
		expect(await screen.findByRole('region', { name: 'Last run, on Ling' })).toBeInTheDocument();
		expect(vi.mocked(api.startTestRun).mock.calls[1][1]).toMatchObject({ slice: '0:10' });
		await waitFor(() => expect(screen.getByLabelText(/^Slice/)).toHaveValue('0:10'));
	});

	it('says what was asked before the server does', async () => {
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(noJob()).mockResolvedValueOnce(streamOf([], true));
		renderPage();
		await waitFor(async () => expect(await runButton()).toBeEnabled());
		fireEvent.click(await runButton());
		const panel = await screen.findByRole('region', { name: 'Tests on Qwen' });
		expect(panel).not.toHaveTextContent('Bare model');
		expect(screen.queryByRole('button', { name: 'Run smoke' })).toBeNull();
	});

	it('says one item was stopped', async () => {
		const asked = header({ job: 'item', benchmark: 'math500', item_id: 'x', tier: undefined, benchmarks: undefined });
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(streamOf([asked, { type: 'done', cancelled: true }]));
		renderPage();
		expect(await screen.findByText('Stopped before it was graded.')).toBeInTheDocument();
	});

	it('sends one item to a cloud entry only once it is chosen, and says it is paid for', async () => {
		renderPage('/benchmarks/run?entry=maths');
		const one = await screen.findByRole('region', { name: 'One item' });
		expect(one).toHaveTextContent('The answer is paid for.');
		fireEvent.change(within(one).getByLabelText('Item id'), { target: { value: 'x' } });
		const ask = within(one).getByRole('button', { name: 'Run item' });
		await waitFor(() => expect(ask).toBeEnabled());
		fireEvent.click(ask);
		await waitFor(() => expect(api.runOneItem).toHaveBeenCalled());
		expect(vi.mocked(api.runOneItem).mock.calls[0][1]).toMatchObject({ target: 'cloud', harness_model: 'maths' });
	});

	it('leaves the forms in place for one item, and says there why it was refused', async () => {
		const asked = header({ job: 'item', benchmark: 'math500', item_id: 'x', tier: undefined, benchmarks: undefined });
		vi.mocked(api.streamTestRun).mockResolvedValueOnce(streamOf([asked, { type: 'error', message: 'no item x' }]));
		renderPage();
		const one = await screen.findByRole('region', { name: 'One item' });
		await waitFor(() => expect(within(one).getByRole('alert')).toHaveTextContent('no item x'));
		expect(await runButton()).toBeInTheDocument();
		expect(screen.queryByRole('region', { name: /^Last run/ })).toBeNull();
	});
});
