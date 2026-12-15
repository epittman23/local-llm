import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import * as api from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { AnswersPage, formatRunLabel, recordTime, timingText } from './AnswersPage';

vi.mock('@/lib/apis/benchmarks', async (importOriginal) => {
	const real = await importOriginal<typeof import('@/lib/apis/benchmarks')>();
	return { ...real, getAnswerRuns: vi.fn(), getAnswers: vi.fn(), getAnswerOne: vi.fn(), getTestsStatus: vi.fn() };
});

vi.mock('@/lib/settings/userSettings', () => ({ useUserSettings: () => ({ settings: {} }) }));

const RUN = {
	suite_run_id: 'smoke-1',
	started_at: 1_700_000_000,
	model: 'qwen3.8-27b',
	tier: 'smoke',
	config_id: 'bd04a851',
	passed: 7,
	attempted: 10
};
const ROWS = [
	{ benchmark: 'humanevalplus', item_id: 'HumanEval/1', outcome: 'fail_assert', reason: 'assert f(1) == 2' },
	{ benchmark: 'humanevalplus', item_id: 'HumanEval/2', outcome: 'no_code' },
	{ benchmark: 'mbppplus', item_id: 'Mbpp/3', outcome: 'fail_timeout' }
];
const answerFor = (item_id: string) => ({
	benchmark: 'humanevalplus',
	item_id,
	model: 'qwen3.8-27b',
	config_id: 'bd04a851',
	suite_run_id: 'smoke-1',
	system_name: null,
	outcome: 'fail_assert',
	reason: 'assert f(1) == 2',
	timings: { predicted_n: 412, predicted_ms: 100_000, prompt_n: 1204, prompt_ms: 16_000 },
	prompt: 'Write f.',
	reasoning: null,
	reasoning_chars: 0,
	content: '```python\ndef f(x):\n    return x\n```'
});

let location = '';
function Where() {
	const l = useLocation();
	location = l.pathname + l.search;
	return null;
}

const renderPage = (url = '/benchmarks/answers') =>
	render(
		<MemoryRouter initialEntries={[url]}>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<TooltipProvider>
					<AnswersPage />
				</TooltipProvider>
				<Where />
			</QueryClientProvider>
		</MemoryRouter>
	);

beforeEach(() => {
	useAuthStore.setState({ token: 'test-token' });
	vi.mocked(api.getTestsStatus).mockResolvedValue({ active: false, job: null, suite_run_id: null, started_at: null });
	vi.mocked(api.getAnswerRuns).mockResolvedValue({ runs: [RUN] });
	vi.mocked(api.getAnswers).mockResolvedValue({ rows: ROWS } as never);
	vi.mocked(api.getAnswerOne).mockImplementation(async (_t, q) => answerFor(q.item_id) as never);
});

describe('Answers formatting', () => {
	it('labels a run with its record time, configuration, tier and score (B-D7, DAT-5)', () => {
		expect(recordTime(0)).toBe('–');
		expect(formatRunLabel(RUN)).toBe(`${recordTime(1_700_000_000)} · qwen3.8-27b @ bd04a851 · smoke · 7/10`);
		expect(recordTime(1_700_000_000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
		expect(formatRunLabel({ ...RUN, config_id: null })).not.toContain('@');
	});

	it('reads timings as tokens and rates with units', () => {
		expect(timingText(null)).toBe('');
		expect(timingText({ predicted_n: 412, predicted_ms: 100_000, prompt_n: 1204, prompt_ms: 16_000 })).toBe(
			'412 tokens generated at 4.1 tokens/s · 1,204 prompt tokens in 16.0 s'
		);
		expect(timingText({ predicted_n: 10, predicted_per_second: 3.25 })).toBe('10 tokens generated at 3.3 tokens/s');
	});
});

describe('AnswersPage', () => {
	it('keeps its content from widening the page and labels its table (#1062)', async () => {
		const { container } = renderPage();
		expect((container.firstElementChild as HTMLElement).className).toContain('min-w-0');
		const region = await screen.findByRole('region', { name: 'Answers' });
		expect(region.getAttribute('data-slot')).toBe('table-container');
	});

	it('names both of its selects by their visible labels (A11Y-2, #987)', async () => {
		renderPage();
		expect(await screen.findByRole('combobox', { name: 'Run' })).toBeTruthy();
		expect(screen.getByRole('combobox', { name: 'Outcome' })).toBeTruthy();
	});

	it('opens an answer from the row button, puts it in the address and renders it (#974, #1046, #1111)', async () => {
		renderPage();
		// The newest run is shown by default, and its id goes in the address (NAV-1).
		await waitFor(() => expect(location).toBe('/benchmarks/answers?run=smoke-1'));
		fireEvent.click(await screen.findByRole('button', { name: /HumanEval\/2/ }));
		await waitFor(() =>
			expect(location).toBe('/benchmarks/answers?run=smoke-1&benchmark=humanevalplus&item=HumanEval%2F2')
		);
		expect(await screen.findByText('2 of 3')).toBeInTheDocument();
		expect(
			await screen.findByText('412 tokens generated at 4.1 tokens/s · 1,204 prompt tokens in 16.0 s')
		).toBeInTheDocument();
		expect(screen.getByText('bd04a851')).toBeInTheDocument();
		// Rendered by the chat's Markdown: the fence is a code block, not literal backticks.
		expect(screen.queryByText(/```python/)).toBeNull();
		fireEvent.click(screen.getByRole('radio', { name: 'Raw text' }));
		expect(screen.getByText(/```python/)).toBeInTheDocument();
	});

	it('restores the run and the open answer from the address, and moves with the arrow keys (NAV-1, NAV-5)', async () => {
		renderPage('/benchmarks/answers?run=smoke-1&benchmark=humanevalplus&item=HumanEval%2F1');
		expect(await screen.findByText('1 of 3')).toBeInTheDocument();
		await waitFor(() =>
			expect(api.getAnswerOne).toHaveBeenCalledWith('test-token', expect.objectContaining({ item_id: 'HumanEval/1' }))
		);
		fireEvent.keyDown(screen.getByRole('button', { name: /HumanEval\/1/ }), { key: 'ArrowDown' });
		expect(await screen.findByText('2 of 3')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Next answer' }));
		expect(await screen.findByText('3 of 3')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Next answer' })).toBeDisabled();
		fireEvent.keyDown(screen.getByRole('heading', { name: 'Mbpp/3' }), { key: 'k' });
		expect(await screen.findByText('2 of 3')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
		await waitFor(() => expect(location).toBe('/benchmarks/answers?run=smoke-1'));
	});

	it('shows a failed list in place with the server reason and a retry (STA-4, #1050)', async () => {
		vi.mocked(api.getAnswers).mockRejectedValue('run not found');
		renderPage();
		expect(await screen.findByText("Couldn't load answers")).toBeInTheDocument();
		expect(screen.getByText('run not found')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
	});

	it('shows failed runs, and no runs, as what they are', async () => {
		vi.mocked(api.getAnswerRuns).mockRejectedValueOnce('database unavailable');
		const { unmount } = renderPage();
		expect(await screen.findByText("Couldn't load runs")).toBeInTheDocument();
		unmount();
		vi.mocked(api.getAnswerRuns).mockResolvedValue({ runs: [] });
		renderPage();
		expect(await screen.findByText('No runs yet')).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Open Tests' }).getAttribute('href')).toBe('/benchmarks/tests');
	});

	it('says when a filter leaves nothing, and a failed answer in place', async () => {
		vi.mocked(api.getAnswers).mockResolvedValue({ rows: [] } as never);
		renderPage('/benchmarks/answers?filter=pass');
		expect(await screen.findByText('Nothing passed in this run.')).toBeInTheDocument();
		vi.mocked(api.getAnswers).mockResolvedValue({ rows: ROWS } as never);
		vi.mocked(api.getAnswerOne).mockRejectedValue('Not found');
		renderPage('/benchmarks/answers?benchmark=mbppplus&item=Mbpp%2F3');
		expect(await screen.findByText("Couldn't load this answer")).toBeInTheDocument();
	});

	it('on a phone moves focus to the opened answer, and Back returns it to the row (NAV-4)', async () => {
		const mm = vi.fn(() => ({ matches: true }) as unknown as MediaQueryList);
		vi.stubGlobal('matchMedia', mm);
		Element.prototype.scrollIntoView = vi.fn();
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: /HumanEval\/2/ }));
		await waitFor(() => expect(document.activeElement?.id).toBe('answers-detail-title'));
		fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
		await waitFor(() =>
			expect(document.activeElement?.getAttribute('data-row-open')).toBe('humanevalplus::HumanEval/2')
		);
		vi.unstubAllGlobals();
	});
});

describe('AnswersPage: prompt, thinking and a run being graded (Phase 2)', () => {
	const OPEN = '/benchmarks/answers?run=smoke-1&benchmark=humanevalplus&item=HumanEval%2F1';

	it('shows the prompt as a user message, and its exact text under Raw text', async () => {
		vi.mocked(api.getAnswerOne).mockResolvedValue({
			...answerFor('HumanEval/1'),
			prompt: '## Task\nWrite `f`.'
		} as never);
		renderPage(OPEN);
		const prompt = await screen.findByTestId('answer-prompt');
		expect(within(prompt).getByRole('heading', { name: 'Task' })).toBeInTheDocument();
		expect(screen.getByRole('radiogroup', { name: 'Show the prompt and answer as' })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('radio', { name: 'Raw text' }));
		expect(screen.queryByTestId('answer-prompt')).not.toBeInTheDocument();
		expect(screen.getByText(/## Task/)).toBeInTheDocument();
	});

	it('shows thinking unless the address turns it off, collapsed past 24 lines with Show all (NAV-1)', async () => {
		const reasoning = Array.from({ length: 30 }, (_, i) => `step ${i + 1}`).join('\n');
		vi.mocked(api.getAnswerOne).mockImplementation(
			async (_t, q) =>
				({
					...answerFor(q.item_id),
					reasoning: q.thinking ? reasoning : null,
					reasoning_chars: reasoning.length
				}) as never
		);
		renderPage(OPEN);
		expect(await screen.findByText(/^Thinking \(/)).toBeInTheDocument();
		expect(screen.getByRole('checkbox', { name: 'Show thinking' })).toBeChecked();
		expect(api.getAnswerOne).toHaveBeenCalledWith('test-token', expect.objectContaining({ thinking: true }));
		const all = screen.getByRole('button', { name: 'Show all' });
		expect(all).toHaveAttribute('aria-expanded', 'false');
		fireEvent.click(all);
		expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
		fireEvent.click(screen.getByRole('checkbox', { name: 'Show thinking' }));
		// The answer stays on screen while it is read again without thinking.
		expect(screen.queryByText('Loading the answer…')).not.toBeInTheDocument();
		await waitFor(() => expect(location).toContain('thinking=0'));
		await waitFor(() => expect(screen.queryByText(/^Thinking \(/)).not.toBeInTheDocument());
	});

	const grading = { active: true, job: 'run', suite_run_id: 'smoke-1', started_at: 1 } as const;
	const finished = { ...grading, active: false } as const;
	const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

	afterEach(() => {
		vi.useRealTimers();
	});

	it('reads a run again every 5 s while Tests grades it, and says the count is so far', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.mocked(api.getTestsStatus).mockResolvedValue(grading);
		renderPage('/benchmarks/answers?run=smoke-1&filter=all');
		expect(await screen.findByText(/3 answers\s*so far/)).toBeInTheDocument();
		const before = vi.mocked(api.getAnswers).mock.calls.length;
		await tick(5_100);
		await waitFor(() => expect(vi.mocked(api.getAnswers).mock.calls.length).toBeGreaterThan(before));
	});

	it('reads the rows once more and the run list again when the run stops being graded', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.mocked(api.getTestsStatus).mockResolvedValue(grading);
		renderPage('/benchmarks/answers?run=smoke-1&filter=all&benchmark=humanevalplus&item=HumanEval%2F2');
		expect(await screen.findByText(/3 answers\s*so far/)).toBeInTheDocument();
		vi.mocked(api.getTestsStatus).mockResolvedValue(finished);
		const rowsBefore = vi.mocked(api.getAnswers).mock.calls.length;
		const runsBefore = vi.mocked(api.getAnswerRuns).mock.calls.length;
		await tick(5_100);
		await waitFor(() => expect(screen.queryByText(/so far/)).not.toBeInTheDocument());
		expect(vi.mocked(api.getAnswers).mock.calls.length).toBeGreaterThan(rowsBefore);
		expect(vi.mocked(api.getAnswerRuns).mock.calls.length).toBeGreaterThan(runsBefore);
		// The open answer stays where it was.
		expect(location).toContain('item=HumanEval%2F2');
		expect(screen.getByRole('heading', { name: 'HumanEval/2' })).toBeInTheDocument();
		// Not live any more: no further reads of the rows.
		const settled = vi.mocked(api.getAnswers).mock.calls.length;
		await tick(15_000);
		expect(vi.mocked(api.getAnswers).mock.calls.length).toBe(settled);
	});

	it('opens on the run being graded before its first answer puts it in the list', async () => {
		vi.mocked(api.getTestsStatus).mockResolvedValue({ ...grading, suite_run_id: 'smoke-2' });
		vi.mocked(api.getAnswers).mockResolvedValue({ rows: [] } as never);
		renderPage('/benchmarks/answers?filter=all');
		expect(await screen.findByText('No answers yet. They appear here as the run grades them.')).toBeInTheDocument();
		await waitFor(() => expect(location).toContain('run=smoke-2'));
		expect(screen.getByRole('combobox', { name: 'Run' })).toHaveTextContent('smoke-2 · being graded, no answers yet');
		expect(api.getAnswers).toHaveBeenCalledWith('test-token', 'smoke-2', 'all');
		expect(api.getAnswers).not.toHaveBeenCalledWith('test-token', 'smoke-1', expect.anything());
	});

	it('says a run being graded has no answers yet, and a finished one has none', async () => {
		vi.mocked(api.getAnswers).mockResolvedValue({ rows: [] } as never);
		vi.mocked(api.getTestsStatus).mockResolvedValue({
			active: true,
			job: 'run',
			suite_run_id: 'smoke-1',
			started_at: 1
		});
		const { unmount } = renderPage('/benchmarks/answers?run=smoke-1&filter=all');
		expect(await screen.findByText('No answers yet. They appear here as the run grades them.')).toBeInTheDocument();
		unmount();
		vi.mocked(api.getTestsStatus).mockResolvedValue({
			active: false,
			job: 'run',
			suite_run_id: 'smoke-1',
			started_at: 1
		});
		renderPage('/benchmarks/answers?run=smoke-1&filter=all');
		expect(await screen.findByText('This run has no answers.')).toBeInTheDocument();
	});
});
