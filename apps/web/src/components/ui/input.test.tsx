import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Input } from './input';

describe('Input (FRM-1, FRM-4)', () => {
	it('is the shared field by default, which the standard gives its edge and fill', () => {
		render(<Input aria-label="Name" />);
		expect(screen.getByRole('textbox', { name: 'Name' })).toHaveAttribute('data-slot', 'input');
	});

	it('bare, draws no edge of its own, fills its box, and keeps the caller’s type size (A11Y-1)', () => {
		render(
			<div data-composite-field>
				<Input variant="bare" aria-label="Secret" className="text-body" placeholder="Value" />
			</div>
		);
		const field = screen.getByRole('textbox', { name: 'Secret' });
		// Not "input": the field rules in standard.css (edge, fill, focus edge) stay off it.
		expect(field).toHaveAttribute('data-slot', 'input-bare');
		expect(field.className).toContain('h-full');
		expect(field.className).toContain('bg-transparent');
		expect(field.className).toContain('text-body');
		expect(field.className).not.toMatch(/\bborder\b|\bring-/);
		expect(field.className).toContain('placeholder:text-foreground-muted');
		expect(field.className).toContain('disabled:text-foreground-disabled');
	});
});
