import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { OutcomeBadgesDemo, SparklineTileDemo, StickyTableDemo, WorkflowTabsDemo } from './benchmarksDemos';

describe('the Benchmarks demos on /ui', () => {
	it('shows every graded outcome as its badge, in its colour', () => {
		const { container } = render(<OutcomeBadgesDemo />);
		const badges = [...container.querySelectorAll('[data-slot=badge]')];
		expect(badges.map((b) => b.textContent)).toEqual([
			'passed',
			'assert failed',
			'error',
			'tests timed out',
			'wrong answer',
			'no code',
			'no answer',
			'out of time',
			'out of context',
			'skipped'
		]);
		expect(badges.map((b) => b.getAttribute('data-outcome'))).toContain('fail_timeout');
		expect(badges.map((b) => b.getAttribute('data-outcome'))).toContain('context_limit');
	});

	it('keeps a long table’s headings and first column in view inside a named region', () => {
		render(
			<MemoryRouter>
				<StickyTableDemo />
			</MemoryRouter>
		);
		const region = screen.getByRole('region', { name: 'Failures, invented' });
		const table = within(region).getByRole('table');
		expect(table).toHaveAttribute('data-sticky-header');
		expect(within(region).getAllByRole('row')).toHaveLength(25);
		expect(within(region).getByRole('columnheader', { name: 'Reasoning, characters' })).toBeTruthy();
		expect(within(region).getByRole('link', { name: 'Demo/100' })).toHaveAttribute('href', '/#ui-failure-Demo-100');
		expect(within(region).getAllByRole('row')[1]).toHaveAttribute('data-opens');
	});

	it('groups the workflow’s tabs and ends the strip with the chip in both its looks', () => {
		render(
			<MemoryRouter initialEntries={['/ui']}>
				<WorkflowTabsDemo />
			</MemoryRouter>
		);
		const nav = screen.getByRole('navigation', { name: 'Benchmarks, demo' });
		expect(within(nav).getByRole('link', { name: 'Run' })).toHaveAttribute('aria-current', 'page');
		expect(within(nav).getAllByRole('link')).toHaveLength(4);
		const pages = screen.getByRole('navigation', { name: 'Run pages, demo' });
		expect(within(pages).getByRole('link', { name: 'Tests' })).toHaveAttribute('aria-current', 'page');
		const [busy, idle] = screen.getAllByRole('status');
		expect(within(busy).getByRole('link')).toHaveTextContent('Tests running · 112 of 300');
		expect(idle).toHaveTextContent('Nothing running');
		expect(within(idle).queryByRole('link')).toBeNull();
	});

	it('draws a key figure’s sparkline as one named picture', () => {
		render(<SparklineTileDemo />);
		const tile = screen.getByRole('region', { name: 'Peak VRAM, demo' });
		expect(within(tile).getByText('5,080 MiB')).toBeTruthy();
		expect(within(tile).getByRole('img').getAttribute('aria-label')).toMatch(/^Peak VRAM over 10 samples/);
	});
});
