import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Slider } from './slider';

const thumb = (name = 'Weight') => screen.getByRole('slider', { name });

describe('Slider (FRM-4)', () => {
	it('is one labelled slider, with its bounds and value on the thumb', () => {
		render(<Slider aria-label="Weight" aria-describedby="help" id="weight" min={0} max={1} step={0.05} value={0.3} onValueChange={vi.fn()} />);
		expect(thumb()).toHaveAttribute('aria-valuemin', '0');
		expect(thumb()).toHaveAttribute('aria-valuemax', '1');
		expect(thumb()).toHaveAttribute('aria-valuenow', '0.3');
		expect(thumb()).toHaveAttribute('aria-describedby', 'help');
		expect(thumb()).toHaveAttribute('id', 'weight');
		expect(thumb()).toHaveAttribute('tabindex', '0');
	});

	it('moves by the keyboard: a step per arrow, the ends with Home and End', () => {
		const onValueChange = vi.fn();
		render(<Slider aria-label="Weight" min={0} max={1} step={0.05} value={0.5} onValueChange={onValueChange} />);
		fireEvent.keyDown(thumb(), { key: 'ArrowRight' });
		fireEvent.keyDown(thumb(), { key: 'ArrowLeft' });
		fireEvent.keyDown(thumb(), { key: 'Home' });
		fireEvent.keyDown(thumb(), { key: 'End' });
		expect(onValueChange.mock.calls).toEqual([[0.55], [0.45], [0], [1]]);
	});

	it('follows its value as the caller changes it', () => {
		function Controlled() {
			const [value, setValue] = useState(2);
			return <Slider aria-label="Weight" min={0} max={10} value={value} onValueChange={setValue} />;
		}
		render(<Controlled />);
		fireEvent.keyDown(thumb(), { key: 'ArrowUp' });
		expect(thumb()).toHaveAttribute('aria-valuenow', '3');
	});

	it.each([
		['nothing set', undefined, '0.5'],
		['an empty value', '', '0.5'],
		['a word', 'abc', '0.5'],
		['a numeric string', '0.25', '0.25'],
		['a value above the range', 7, '1'],
		['a value below the range', -2, '0'],
		['a value between steps, at the nearest step', 0.77, '0.75'],
		['a value just under a step, at that step', 0.83, '0.85']
	] as const)('shows %s as a native range would, without reporting a change', (_, value, shown) => {
		const onValueChange = vi.fn();
		render(<Slider aria-label="Weight" min={0} max={1} step={0.05} value={value} onValueChange={onValueChange} />);
		expect(thumb()).toHaveAttribute('aria-valuenow', shown);
		expect(onValueChange).not.toHaveBeenCalled();
	});

	it('does nothing while disabled, and says so', () => {
		const onValueChange = vi.fn();
		render(<Slider aria-label="Weight" disabled value={5} onValueChange={onValueChange} />);
		expect(thumb()).toHaveAttribute('data-disabled');
		expect(thumb()).not.toHaveAttribute('tabindex');
		fireEvent.keyDown(thumb(), { key: 'ArrowRight' });
		expect(onValueChange).not.toHaveBeenCalled();
	});

	it('is disabled by a disabled fieldset around it, and enabled again when the fieldset is', async () => {
		const onValueChange = vi.fn();
		function Held() {
			const [held, setHeld] = useState(true);
			return (
				<>
					<fieldset disabled={held}>
						<fieldset>
							<Slider aria-label="Weight" value={5} onValueChange={onValueChange} />
						</fieldset>
					</fieldset>
					<button type="button" onClick={() => setHeld(false)}>
						Release
					</button>
				</>
			);
		}
		render(<Held />);
		expect(thumb()).toHaveAttribute('data-disabled');
		fireEvent.keyDown(thumb(), { key: 'ArrowRight' });
		expect(onValueChange).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Release' }));
		await waitFor(() => expect(thumb()).not.toHaveAttribute('data-disabled'));
		fireEvent.keyDown(thumb(), { key: 'ArrowRight' });
		expect(onValueChange).toHaveBeenCalledWith(6);
	});

	it('draws with the standard’s tokens, not palette colours (COL-1, COL-4)', () => {
		const { container } = render(<Slider aria-label="Weight" value={5} onValueChange={vi.fn()} />);
		const track = container.querySelector('[data-slot="slider-track"]');
		const range = container.querySelector('[data-slot="slider-range"]');
		expect(track?.className).toContain('border-border-control');
		expect(track?.className).toContain('bg-surface-3');
		expect(range?.className).toContain('bg-primary');
		expect(range?.className).toContain('data-disabled:bg-foreground-disabled');
		expect(thumb().className).toContain('focus-visible:ring-3');
		const css = readFileSync(resolve(process.cwd(), 'src/styles/standard.css'), 'utf8');
		expect(css).toMatch(/--primary: var\(--brand\)/);
	});

	it('keeps a step grid that does not reach max inside it, as a native range does', () => {
		render(<Slider aria-label="Weight" min={0} max={1} step={0.4} value={1} onValueChange={vi.fn()} />);
		expect(thumb()).toHaveAttribute('aria-valuenow', '0.8');
	});
});
