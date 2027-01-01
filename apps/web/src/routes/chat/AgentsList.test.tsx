import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSubagents } from '@/lib/chat/subagents';
import { AgentsList } from './AgentsList';

const now = Math.floor(Date.now() / 1000);
const ROWS = parseSubagents([
	{
		id: 's3',
		task: 'Fit the regression',
		mode: 'background',
		state: 'running',
		started_at: now - 120,
		duration: 120,
		context: { used: 20000, window: 65536, threshold: 52000, breakdown: { messages: 20000 } },
		last_step: {
			type: 'function_call',
			id: 'c1',
			call_id: 'c1',
			name: 'bash',
			arguments: JSON.stringify({ command: 'python fit.py', description: 'Fit the model' }),
			status: 'in_progress'
		}
	},
	{ id: 's2', task: 'Read the survey', mode: 'foreground', state: 'done', started_at: now - 600, duration: 192 },
	{ id: 's1', task: 'Plot it', mode: 'foreground', state: 'failed', started_at: now - 900, duration: 5 },
	{ id: 's0', task: 'Email it', mode: 'foreground', state: 'cancelled', started_at: now - 1000, duration: 1 }
]);

function show(props: Partial<Parameters<typeof AgentsList>[0]> = {}) {
	const handlers = {
		onRetry: vi.fn(),
		onOpen: vi.fn(),
		onStop: vi.fn(async () => undefined)
	};
	render(<AgentsList rows={ROWS} loading={false} failed={false} {...handlers} {...props} />);
	return handlers;
}

afterEach(cleanup);

describe('AgentsList', () => {
	it('lists each sub-agent with its task, state as a word and icon, mode, time and last step', () => {
		show();
		const rows = screen.getAllByTestId('subagent-row');
		expect(rows).toHaveLength(4);
		const [running, done, failed, cancelled] = rows;
		expect(running.textContent).toContain('Fit the regression');
		expect(running.textContent).toContain('Running');
		expect(running.textContent).toContain('Background');
		expect(running.textContent).toContain('Started 2 minutes ago');
		expect(running.textContent).toContain('2 min');
		// Titled as the reply's own steps are.
		expect(running.textContent).toContain('Fit the model');
		expect(within(running).getByTestId('context-meter')).toBeInTheDocument();
		expect(done.textContent).toContain('3 min 12 s');
		// COL-3: a word, its icon and its colour, never the colour alone.
		const word = (row: HTMLElement) => row.querySelector('[data-state]') as HTMLElement;
		expect(word(done)).toHaveTextContent('Done');
		expect(word(done).className).toContain('text-success');
		expect(word(done).querySelector('svg')).not.toBeNull();
		expect(word(failed)).toHaveTextContent('Failed');
		expect(word(failed).className).toContain('text-danger');
		expect(word(cancelled)).toHaveTextContent('Cancelled');
		expect(word(cancelled).className).toContain('text-foreground-muted');
		// A finished one has no reading to show and nothing to stop.
		expect(within(done).queryByTestId('context-meter')).toBeNull();
		expect(within(done).queryByRole('button', { name: /^Stop/ })).toBeNull();
	});

	it('opens a sub-agent from its row, by pointer or keyboard', () => {
		const { onOpen } = show();
		const open = screen.getByRole('button', { name: /^Read the survey/ });
		fireEvent.click(open);
		expect(onOpen).toHaveBeenCalledWith('s2');
		// A real button: Enter and Space press it, and it is in the tab order.
		expect(open.tagName).toBe('BUTTON');
		expect(open.getAttribute('tabindex')).toBeNull();
	});

	it('stops a running one, saying so while it is asked', async () => {
		let settle!: () => void;
		const onStop = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					settle = resolve;
				})
		);
		show({ onStop });
		const stop = screen.getByRole('button', { name: 'Stop Fit the regression' });
		fireEvent.click(stop);
		expect(onStop).toHaveBeenCalledWith('s3');
		expect(stop).toHaveTextContent('Stopping…');
		expect(stop).toBeDisabled();
		expect(stop.getAttribute('aria-busy')).toBe('true');
		fireEvent.click(stop);
		expect(onStop).toHaveBeenCalledTimes(1);
		settle();
		await waitFor(() => expect(stop).toHaveTextContent(/^Stop$/));
		expect(stop).not.toBeDisabled();
	});

	it('shows a skeleton while it loads, never an empty list', () => {
		show({ rows: [], loading: true });
		expect(screen.getByTestId('agents-loading')).toBeInTheDocument();
		expect(screen.queryByText('No sub-agents in this chat yet')).toBeNull();
	});

	it('says what belongs here when there are none', () => {
		show({ rows: [] });
		expect(screen.getByRole('heading', { name: 'No sub-agents in this chat yet' })).toBeInTheDocument();
	});

	it('says the list failed in place, with Try again', () => {
		const { onRetry } = show({ rows: [], failed: true, error: 'Server down' });
		expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the sub-agents");
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(onRetry).toHaveBeenCalled();
	});
});
