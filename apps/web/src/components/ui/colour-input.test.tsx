import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ColourInput } from './colour-input';

describe('ColourInput (FRM-4)', () => {
	it('is the browser’s colour field, labelled, in the field tokens and the focus ring', () => {
		const onChange = vi.fn();
		render(<ColourInput aria-label="Accent: pick a colour" value="#112233" onChange={onChange} />);
		const field = screen.getByLabelText('Accent: pick a colour');
		expect(field).toHaveAttribute('type', 'color');
		expect(field).toHaveValue('#112233');
		expect(field.className).toContain('border-border-control');
		expect(field.className).toContain('focus-visible:ring-3');
		expect(field).not.toHaveAttribute('tabindex');
		fireEvent.change(field, { target: { value: '#abcdef' } });
		expect(onChange).toHaveBeenCalledOnce();
	});

	it('as a picker only, draws nothing and is reached through the control that opens it', () => {
		const ref = createRef<HTMLInputElement>();
		render(<ColourInput ref={ref} variant="picker" data-testid="picker" value="#000000" onChange={vi.fn()} />);
		const field = screen.getByTestId('picker');
		expect(ref.current).toBe(field);
		expect(field).toHaveAttribute('type', 'color');
		expect(field).toHaveAttribute('aria-hidden', 'true');
		expect(field).toHaveAttribute('tabindex', '-1');
		expect(field.className).toBe('sr-only');
	});
});
