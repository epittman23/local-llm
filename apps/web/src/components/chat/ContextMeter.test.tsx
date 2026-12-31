import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseContextReading, shortCount } from '@/lib/chat/contextMeter';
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
	it('shows the share of where compaction starts as a ring, and opens the breakdown on a click', () => {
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
		const button = screen.getByRole('button', { name: 'Context: 76% used' });
		expect(button).toHaveAttribute('data-level', 'ok');
		// Where it leads, for a screen reader: the numbers are no longer behind it but in the sidebar.
		expect(button).toHaveAccessibleDescription('Opens the Context tab in Activity');
		expect(screen.getByTestId('context-ring')).toBeInTheDocument();
		fireEvent.click(button);
		expect(onOpen).toHaveBeenCalledTimes(1);
		// The popover went: the breakdown is the chat sidebar's Context tab.
		expect(screen.queryByTestId('context-breakdown')).toBeNull();
	});
	it('on a phone is a round button with the percentage inside the ring', () => {
		const onOpen = vi.fn();
		const { rerender } = render(<ContextMeter phone reading={read({ used: 29500, window: 65536 })} onOpen={onOpen} />);
		const button = screen.getByRole('button', { name: 'Context: 45% used' });
		expect(button).toHaveTextContent(/^45$/);
		expect(screen.getByTestId('context-ring')).toBeInTheDocument();
		fireEvent.click(button);
		expect(onOpen).toHaveBeenCalledTimes(1);
		rerender(<ContextMeter phone reading={read({ used: 62000, window: 65536 })} onOpen={onOpen} />);
		expect(button).toHaveAttribute('data-level', 'near');
		expect(button).toHaveAccessibleName('Context: 94% used. Nearly full');
		// A large window: one decimal, the same in the name.
		rerender(<ContextMeter phone reading={read({ used: 8910, window: 1_000_000 })} onOpen={onOpen} />);
		expect(button).toHaveTextContent(/^0\.8$/);
		expect(button).toHaveAccessibleName('Context: 0.8% used');
		// With no known window there is nothing to be a share of: the tokens, short, and no ring.
		rerender(<ContextMeter phone reading={read({ used: 8910 })} onOpen={onOpen} />);
		expect(button).toHaveTextContent(/^8\.9k$/);
		expect(button).toHaveAccessibleName('Context: 8.9k tokens used');
		expect(screen.queryByTestId('context-ring')).toBeNull();
	});
	it.each([
		[950, '950'],
		[9949, '9.9k'],
		[9950, '10k'],
		[128_000, '128k'],
		[999_499, '999k'],
		[999_500, '1.0M']
	])('writes %i tokens as %s', (n, text) => {
		expect(shortCount(n)).toBe(text);
	});
	it('is a named picture, not a control, where nothing opens from it (a sub-agent row)', () => {
		render(<ContextMeter reading={read({ used: 20000, window: 65536, threshold: 52000 })} />);
		const meter = screen.getByTestId('context-meter');
		expect(screen.queryByRole('button')).toBeNull();
		expect(meter).toHaveAttribute('role', 'img');
		expect(meter).toHaveAccessibleName('Context: 38% used');
	});
	it('says, not only shows in colour, that it is past the threshold or full', () => {
		const { rerender } = render(<ContextMeter reading={read({ used: 53000, window: 65536, threshold: 52000 })} />);
		const meter = screen.getByTestId('context-meter');
		expect(meter).toHaveAttribute('data-level', 'near');
		expect(meter).toHaveAccessibleName('Context: 100% used. Past where earlier steps are summarized');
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
	it('breaks the reading down: the tokens of where compaction starts, the parts as a bar and a list, and the full window', () => {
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
		expect(screen.getByRole('heading', { name: 'Context' })).toBeInTheDocument();
		expect(breakdown).toHaveTextContent('40,000 of 52,000 tokens (76%)');
		expect(breakdown).toHaveTextContent(
			"Earlier steps are summarized at 100%. The model's full window is 65,536 tokens."
		);
		expect(breakdown).toHaveTextContent('Measured by the model server; the parts are estimates.');
		expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
			'System prompt2,000',
			'Tool definitions6,000',
			'Earlier messages12,000',
			"This reply's steps20,000"
		]);
		expect(screen.getByRole('img', { name: /System prompt: 2,000 tokens/ })).toBeInTheDocument();
	});
	it('says in tokens where compaction starts when the window is not known', () => {
		render(<ContextBreakdown reading={read({ used: 12345, window: null, threshold: 80000 })} />);
		const breakdown = screen.getByTestId('context-breakdown');
		expect(breakdown).toHaveTextContent("12,345 tokens; the model's window is not known");
		expect(breakdown).toHaveTextContent('Earlier steps are summarized from 80,000 tokens.');
	});
	it('says neither where compaction starts nor that it is off when the window comes first', () => {
		render(<ContextBreakdown reading={read({ used: 16384, window: 65536, threshold: 80000 })} />);
		const breakdown = screen.getByTestId('context-breakdown');
		expect(breakdown).toHaveTextContent('16,384 of 65,536 tokens (25%)');
		expect(breakdown).not.toHaveTextContent('summarized');
		expect(breakdown).not.toHaveTextContent('Compaction is off');
	});
	it('measures against the window when compaction is off, and the breakdown says so', () => {
		const reading = read({ used: 16384, window: 65536, threshold: null, breakdown: { messages: 16384 } });
		render(<ContextMeter reading={reading} onOpen={vi.fn()} />);
		expect(screen.getByRole('button', { name: 'Context: 25% used' })).toBeInTheDocument();
		expect(screen.getByTestId('context-ring')).toBeInTheDocument();
		render(<ContextBreakdown reading={reading} />);
		expect(screen.getByTestId('context-breakdown')).toHaveTextContent('16,384 of 65,536 tokens (25%)');
		expect(screen.getByTestId('context-breakdown')).toHaveTextContent('Compaction is off.');
	});
});
