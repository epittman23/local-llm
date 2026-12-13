import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseContextReading } from '@/lib/chat/contextMeter';
import { ContextBreakdown, ContextMeter } from './ContextMeter';

afterEach(cleanup);

const read = (raw: Record<string, unknown>) => {
	const r = parseContextReading(raw);
	if (!r) throw new Error('the sample reading did not parse');
	return r;
};

describe('ContextMeter', () => {
	it('shows nothing before the first reading', () => {
		const { container } = render(<ContextMeter reading={null} />);
		expect(container).toBeEmptyDOMElement();
	});
	it('shows the share of the window as a ring with the threshold tick, and opens the breakdown on a click', () => {
		const onOpen = vi.fn();
		render(
			<ContextMeter
				reading={read({
					used: 40000,
					window: 65536,
					threshold: 52000,
					measured: true,
					breakdown: { system: 2000, tools: 6000, messages: 12000, steps: 20000 }
				})}
				onOpen={onOpen}
			/>
		);
		const button = screen.getByRole('button', { name: 'Context: 61% of the window used' });
		expect(button).toHaveAttribute('data-level', 'ok');
		expect(screen.getByTestId('context-ring')).toBeInTheDocument();
		expect(screen.getByTestId('context-threshold')).toBeInTheDocument();
		fireEvent.click(button);
		expect(onOpen).toHaveBeenCalledTimes(1);
		// The popover went: the breakdown is the chat sidebar's Context tab.
		expect(screen.queryByTestId('context-breakdown')).toBeNull();
	});
	it('is a named picture, not a control, where nothing opens from it (a sub-agent row)', () => {
		render(<ContextMeter reading={read({ used: 20000, window: 65536, threshold: 52000 })} />);
		const meter = screen.getByTestId('context-meter');
		expect(screen.queryByRole('button')).toBeNull();
		expect(meter).toHaveAttribute('role', 'img');
		expect(meter).toHaveAccessibleName('Context: 30% of the window used');
	});
	it('says, not only shows in colour, that it is past the threshold or full', () => {
		const { rerender } = render(<ContextMeter reading={read({ used: 53000, window: 65536, threshold: 52000 })} />);
		const meter = screen.getByTestId('context-meter');
		expect(meter).toHaveAttribute('data-level', 'near');
		expect(meter).toHaveAccessibleName('Context: 80% of the window used. Past where earlier steps are summarized');
		rerender(<ContextMeter reading={read({ used: 66000, window: 65536, threshold: 52000 })} />);
		expect(meter).toHaveAttribute('data-level', 'full');
		render(<ContextBreakdown reading={read({ used: 66000, window: 65536, threshold: 52000 })} />);
		expect(screen.getByTestId('context-breakdown')).toHaveTextContent('The window is full');
	});
	it('shows the tokens used and no ring without a known window', () => {
		render(
			<ContextMeter reading={read({ used: 12345, window: null, threshold: null, breakdown: { messages: 12345 } })} />
		);
		expect(screen.getByRole('img', { name: 'Context: 12,345 tokens used' })).toBeInTheDocument();
		expect(screen.queryByTestId('context-ring')).toBeNull();
		cleanup();
		render(
			<ContextBreakdown
				reading={read({ used: 12345, window: null, threshold: null, breakdown: { messages: 12345 } })}
			/>
		);
		const breakdown = screen.getByTestId('context-breakdown');
		expect(breakdown).toHaveTextContent("12,345 tokens; the model's window is not known");
		expect(breakdown).toHaveTextContent('Compaction is off. Estimated before the request.');
	});
	it('breaks the reading down: the tokens of the window, the parts as a bar and a list, and the threshold', () => {
		render(
			<ContextBreakdown
				reading={read({
					used: 40000,
					window: 65536,
					threshold: 52000,
					measured: true,
					breakdown: { system: 2000, tools: 6000, messages: 12000, steps: 20000 }
				})}
			/>
		);
		const breakdown = screen.getByTestId('context-breakdown');
		expect(screen.getByRole('heading', { name: 'Context window' })).toBeInTheDocument();
		expect(breakdown).toHaveTextContent('40,000 of 65,536 tokens (61%)');
		expect(breakdown).toHaveTextContent('Earlier steps are summarized from 52,000 tokens.');
		expect(breakdown).toHaveTextContent('Measured by the model server; the parts are estimates.');
		expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
			'System prompt2,000',
			'Tool definitions6,000',
			'Earlier messages12,000',
			"This reply's steps20,000"
		]);
		expect(screen.getByRole('img', { name: /System prompt: 2,000 tokens/ })).toBeInTheDocument();
	});
});
