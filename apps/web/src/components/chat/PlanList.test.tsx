import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { parsePlan } from '@/lib/chat/tasks';
import { PlanList, PlanSteps } from './PlanList';

const plan = parsePlan([
	{ id: '1', content: 'Load the data', status: 'completed' },
	{ id: '2', content: 'Fit the model', status: 'in_progress' },
	{ id: '3', content: 'Plot the residuals', status: 'pending' },
	{ id: '4', content: 'Email the report', status: 'cancelled' }
]);
const finished = parsePlan([{ id: '1', content: 'Load the data', status: 'completed' }]);

afterEach(() => {
	cleanup();
	sessionStorage.clear();
});

const toggle = () => screen.getByRole('button', { name: /^Plan/ });

describe('PlanList', () => {
	it('shows nothing without a plan', () => {
		const { container } = render(<PlanList chatId="c1" plan={[]} generating={false} phone={false} />);
		expect(container).toBeEmptyDOMElement();
	});
	it('lists every step with its state, the count, and the step in progress marked', () => {
		render(<PlanList chatId="c1" plan={plan} generating phone={false} />);
		expect(toggle()).toHaveAttribute('aria-expanded', 'true');
		expect(toggle()).toHaveTextContent('1 of 4 done, 1 cancelled');
		const items = screen.getAllByRole('listitem');
		expect(items.map((li) => li.dataset.status)).toEqual(['completed', 'in_progress', 'pending', 'cancelled']);
		expect(items[1]).toHaveAttribute('aria-current', 'step');
		expect(items[1]).toHaveTextContent('In progress: Fit the model');
		expect(items[0]).toHaveTextContent('Done: Load the data');
		expect(items[3]).toHaveTextContent('Cancelled: Email the report');
	});
	it('shows no step in progress once no reply is running, as after Stop', () => {
		const { rerender } = render(<PlanList chatId="c1" plan={plan} generating={false} phone={false} />);
		expect(screen.getAllByRole('listitem').map((li) => li.dataset.status)).toEqual([
			'completed',
			'pending',
			'pending',
			'cancelled'
		]);
		expect(screen.queryByText('In progress')).toBeNull();
		fireEvent.click(toggle());
		expect(toggle()).not.toHaveTextContent('In progress');
		// A reply that goes on with the plan shows its step again.
		rerender(<PlanList chatId="c1" plan={plan} generating phone={false} />);
		fireEvent.click(toggle());
		expect(screen.getAllByRole('listitem').map((li) => li.dataset.status)).toContain('in_progress');
	});
	it('starts collapsed at phone width, naming the step in progress on its header line', () => {
		render(<PlanList chatId="c1" plan={plan} generating phone />);
		expect(toggle()).toHaveAttribute('aria-expanded', 'false');
		expect(screen.queryByRole('list')).toBeNull();
		expect(toggle()).toHaveTextContent('In progress: Fit the model');
	});
	it('starts collapsed once finished with no reply running, and open while one runs', () => {
		const { rerender } = render(<PlanList chatId="c1" plan={finished} generating={false} phone={false} />);
		expect(toggle()).toHaveAttribute('aria-expanded', 'false');
		rerender(<PlanList chatId="c1" plan={finished} generating phone={false} />);
		expect(toggle()).toHaveAttribute('aria-expanded', 'true');
	});
	it('keeps the collapse choice per chat', () => {
		const { rerender } = render(<PlanList chatId="c1" plan={plan} generating phone={false} />);
		fireEvent.click(toggle());
		expect(toggle()).toHaveAttribute('aria-expanded', 'false');
		rerender(<PlanList chatId="c2" plan={plan} generating phone={false} />);
		expect(toggle()).toHaveAttribute('aria-expanded', 'true');
		rerender(<PlanList chatId="c1" plan={plan} generating phone={false} />);
		expect(toggle()).toHaveAttribute('aria-expanded', 'false');
	});
	it("reads as a reply's step lines: no box, a muted first line, muted steps and the current one in the text colour", () => {
		render(<PlanList chatId="c1" plan={plan} generating phone={false} />);
		const region = screen.getByRole('region', { name: 'Plan' });
		expect(region.className).not.toMatch(/\b(border|bg-|rounded)/);
		expect(toggle()).toHaveTextContent('Plan·1 of 4 done, 1 cancelled');
		expect(toggle()).toHaveClass('text-foreground-muted');
		const items = screen.getAllByRole('listitem');
		expect(items[1]).toHaveClass('text-foreground');
		for (const i of [0, 2, 3]) expect(items[i]).toHaveClass('text-foreground-muted');
	});
});

describe('PlanSteps', () => {
	it("lists the steps on their own, as the chat sidebar's Plan section shows them", () => {
		render(<PlanSteps plan={plan} />);
		const items = screen.getAllByRole('listitem');
		expect(items.map((li) => li.textContent)).toEqual([
			'Done: Load the data',
			'In progress: Fit the modelIn progress',
			'To do: Plot the residuals',
			'Cancelled: Email the reportCancelled'
		]);
		expect(items[1]).toHaveAttribute('aria-current', 'step');
		expect(screen.queryByRole('button')).toBeNull();
	});
});
