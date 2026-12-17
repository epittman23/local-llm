import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SensitiveInput } from './SensitiveInput';

describe('SensitiveInput', () => {
	const toggle = () => screen.getByRole('button', { name: 'Make password visible in the user interface' });

	it('masks the value until the eye button is pressed', () => {
		render(<SensitiveInput value="secret" onChange={vi.fn()} placeholder="API key" />);
		expect(screen.getByLabelText('API key')).toHaveAttribute('type', 'password');
		expect(toggle()).toHaveAttribute('aria-pressed', 'false');
		fireEvent.click(toggle());
		expect(screen.getByLabelText('API key')).toHaveAttribute('type', 'text');
		expect(toggle()).toHaveAttribute('aria-pressed', 'true');
	});

	it('masks the value again on a second press', () => {
		render(<SensitiveInput value="secret" onChange={vi.fn()} placeholder="API key" variant="settings" />);
		fireEvent.click(toggle());
		fireEvent.click(toggle());
		expect(screen.getByLabelText('API key')).toHaveAttribute('type', 'password');
	});

	it('read-only, is disabled and not required, its text in the disabled grey', () => {
		render(<SensitiveInput value="secret" onChange={vi.fn()} placeholder="API key" variant="settings" readOnly />);
		const field = screen.getByLabelText('API key');
		expect(field).toBeDisabled();
		expect(field).not.toBeRequired();
		expect(field).toHaveAttribute('data-slot', 'input-bare');
		expect(field.className).toContain('disabled:text-foreground-disabled');
		expect(field.closest('[data-composite-field]')).not.toBeNull();
	});

	it('editable, is required by default and passes on what is typed', () => {
		const onChange = vi.fn();
		render(<SensitiveInput value="" onChange={onChange} placeholder="API key" />);
		const field = screen.getByLabelText('API key');
		expect(field).toBeRequired();
		fireEvent.change(field, { target: { value: 'k-1' } });
		expect(onChange).toHaveBeenCalledWith('k-1');
	});
});
