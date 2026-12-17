import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PagePagination, pageWindow } from './PagePagination';

describe('PagePagination', () => {
	it('shows a link that cannot move in the disabled foreground, not faded (ACT-5, COL-2)', () => {
		render(<PagePagination page={1} count={30} perPage={10} onPageChange={vi.fn()} />);
		const previous = screen.getByRole('link', { name: 'Go to previous page' });
		const next = screen.getByRole('link', { name: 'Go to next page' });
		expect(previous).toHaveAttribute('aria-disabled', 'true');
		expect(previous).toHaveClass('text-foreground-disabled', 'pointer-events-none');
		expect(previous.className.split(' ')).not.toContainEqual(expect.stringMatching(/^opacity-/));
		expect(next).toHaveAttribute('aria-disabled', 'false');
		expect(next).not.toHaveClass('text-foreground-disabled');
	});

	it('moves to the next page, and not past the last', () => {
		const onPageChange = vi.fn();
		const { rerender } = render(<PagePagination page={2} count={30} perPage={10} onPageChange={onPageChange} />);
		fireEvent.click(screen.getByRole('link', { name: 'Go to next page' }));
		expect(onPageChange).toHaveBeenCalledWith(3);
		rerender(<PagePagination page={3} count={30} perPage={10} onPageChange={onPageChange} />);
		expect(screen.getByRole('link', { name: 'Go to next page' })).toHaveClass('text-foreground-disabled');
		fireEvent.click(screen.getByRole('link', { name: 'Go to next page' }));
		expect(onPageChange).toHaveBeenCalledTimes(1);
	});

	it('windows the page numbers around the current page', () => {
		expect(pageWindow(5, 10)).toEqual([1, 'ellipsis-left', 4, 5, 6, 'ellipsis-right', 10]);
	});
});
