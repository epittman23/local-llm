import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InputVariablesDialog } from './InputVariablesDialog';

describe('InputVariablesDialog', () => {
	it('names the checkbox by its variable and saves its state as a boolean', () => {
		const onSubmit = vi.fn();
		render(
			<InputVariablesDialog
				variables={{ verbose: { type: 'checkbox' }, topic: { type: 'text' } }}
				onSubmit={onSubmit}
				onCancel={() => {}}
			/>
		);
		// Inside a form, Radix also renders a hidden input for the checkbox, so find it by role.
		const box = screen.getByRole('checkbox', { name: 'verbose' });
		expect(box).not.toBeChecked();

		fireEvent.click(box);
		expect(box).toBeChecked();
		fireEvent.change(screen.getByLabelText('topic'), { target: { value: 'tides' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(onSubmit).toHaveBeenLastCalledWith({ verbose: true, topic: 'tides' });

		fireEvent.click(box);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(onSubmit).toHaveBeenLastCalledWith({ verbose: false, topic: 'tides' });
	});

	it('starts a checkbox from its default', () => {
		const onSubmit = vi.fn();
		render(
			<InputVariablesDialog
				variables={{ strict: { type: 'checkbox', default: true } }}
				onSubmit={onSubmit}
				onCancel={() => {}}
			/>
		);
		const box = screen.getByRole('checkbox', { name: 'strict' });
		expect(box).toBeChecked();

		fireEvent.click(box);
		expect(box).not.toBeChecked();
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(onSubmit).toHaveBeenCalledWith({ strict: false });
	});
});
