import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FloatingActionsDialog, ImageCompressionDialog } from './InterfaceManageDialogs';

describe('FloatingActionsDialog', () => {
	it('edits a custom action in the shared fields and saves it on Save', () => {
		const onSave = vi.fn();
		render(
			<FloatingActionsDialog
				open
				onOpenChange={vi.fn()}
				value={[{ id: 'ask', label: 'Ask', input: true, prompt: 'Explain {{SELECTED_CONTENT}}' }]}
				onSave={onSave}
			/>
		);
		const label = screen.getByRole('textbox', { name: 'Button Label' });
		expect(label).toHaveAttribute('data-slot', 'input');
		expect(screen.getByRole('textbox', { name: 'Button Prompt' })).toHaveAttribute('data-slot', 'textarea');
		fireEvent.change(label, { target: { value: 'Ask more' } });
		fireEvent.change(screen.getByRole('textbox', { name: 'Button ID' }), { target: { value: 'ask-more' } });
		fireEvent.change(screen.getByRole('textbox', { name: 'Button Prompt' }), { target: { value: 'Why?' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(onSave).toHaveBeenCalledWith([{ id: 'ask-more', label: 'Ask more', input: true, prompt: 'Why?' }]);
	});
});

describe('ImageCompressionDialog', () => {
	it('saves the width and height typed in the shared number fields, an emptied one as unset', () => {
		const onSave = vi.fn();
		render(<ImageCompressionDialog open onOpenChange={vi.fn()} value={{ width: 800, height: 600 }} onSave={onSave} />);
		const width = screen.getByRole('spinbutton', { name: 'Image Max Compression Size width' });
		expect(width).toHaveAttribute('data-slot', 'input');
		fireEvent.change(width, { target: { value: '1024' } });
		fireEvent.change(screen.getByRole('spinbutton', { name: 'Image Max Compression Size height' }), {
			target: { value: '' }
		});
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(onSave).toHaveBeenCalledWith({ width: 1024, height: '' });
	});
});
