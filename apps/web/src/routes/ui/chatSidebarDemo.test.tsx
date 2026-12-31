import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { parseContextReading } from '@/lib/chat/contextMeter';
import { parseSubagents } from '@/lib/chat/subagents';
import { parsePlan } from '@/lib/chat/tasks';
import { ChatSidebarDemo } from './chatSidebarDemo';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
	cleanup();
	vi.mocked(toast.success).mockClear();
	localStorage.clear();
});

const now = Math.floor(Date.now() / 1000);
const AGENTS = parseSubagents([
	{ id: 'a1', task: 'Fit the regression', mode: 'background', state: 'running', started_at: now - 60, duration: 60 },
	{ id: 'a0', task: 'Load the data', mode: 'foreground', state: 'done', started_at: now - 600, duration: 90 }
]);
const PLAN = parsePlan([{ id: '1', content: 'Load the data', status: 'completed' }]);
const READING = parseContextReading({ used: 20000, window: 65536, threshold: 52000, breakdown: { messages: 20000 } });

function show() {
	render(
		<TooltipProvider>
			<ChatSidebarDemo plan={PLAN} agents={AGENTS} context={READING} />
		</TooltipProvider>
	);
	return screen.getByRole('button', { name: '1 agent running' });
}

describe('ChatSidebarDemo', () => {
	it('opens by itself where it is a column, without taking the focus, beside both kinds of button', () => {
		const button = show();
		expect(screen.getByRole('button', { name: 'Activity' })).toHaveAttribute('aria-pressed', 'false');
		expect(button).toHaveAttribute('aria-pressed', 'true');
		expect(screen.getByRole('complementary', { name: 'Activity' })).toBeInTheDocument();
		expect(document.activeElement).not.toBe(screen.getByRole('heading', { level: 2, name: 'Activity' }));
		expect(screen.getByRole('region', { name: 'Agents' })).toHaveTextContent('1 running');
	});

	it('closes from its button or its Close, and opened by hand takes the focus to its heading', () => {
		const button = show();
		fireEvent.click(button);
		expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
		fireEvent.click(button);
		expect(screen.getByRole('heading', { level: 2, name: 'Activity' })).toHaveFocus();
		fireEvent.click(screen.getByRole('button', { name: 'Close activity' }));
		expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
	});

	it("says what a sub-agent's row and its Stop would do, without asking the server", async () => {
		show();
		fireEvent.click(screen.getByRole('button', { name: /^Load the data/ }));
		expect(toast.success).toHaveBeenCalledWith("Opened the sub-agent's chat");
		fireEvent.click(screen.getByRole('button', { name: 'Stop Fit the regression' }));
		await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith('Stopped the sub-agent'));
	});

	it('opens and closes folders on Files, refreshes, and opens a file', () => {
		show();
		fireEvent.click(screen.getByRole('button', { name: /^Show files/ }));
		const data = screen.getByRole('button', { name: 'data' });
		expect(data).toHaveAttribute('aria-expanded', 'true');
		fireEvent.click(data);
		expect(data).toHaveAttribute('aria-expanded', 'false');
		fireEvent.click(data);
		expect(data).toHaveAttribute('aria-expanded', 'true');
		fireEvent.click(screen.getByRole('button', { name: 'Refresh the files' }));
		expect(toast.success).toHaveBeenCalledWith('Refreshed the files');
		fireEvent.click(screen.getByRole('button', { name: /^report\.html/ }));
		expect(toast.success).toHaveBeenCalledWith('Opened report.html in the canvas');
	});

	it('shows the plan, the breakdown and a stand-in for Controls', () => {
		show();
		expect(within(screen.getByRole('region', { name: 'Plan' })).getByRole('listitem')).toHaveTextContent(
			'Done: Load the data'
		);
		expect(screen.getByTestId('context-breakdown')).toHaveTextContent('20,000 of 52,000 tokens (38%)');
		fireEvent.click(screen.getByRole('button', { name: /^Controls/ }));
		expect(screen.getByText("The chat's Controls: its system prompt, files and parameters.")).toBeInTheDocument();
	});
});
