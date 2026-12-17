import type * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * The shared colour field (FRM-4): the browser's own colour picker, which no
 * shared component can replace, in a box drawn with the field tokens (FRM-1,
 * COL-4) and the focus ring (A11Y-1). Its value is `#rrggbb`, as the native
 * input's always is. It needs a label (`aria-label`, or a `Label` with
 * `htmlFor`), like any field.
 *
 * `variant="picker"` draws nothing on the page: for a control that opens the
 * picker itself, through `showPicker()`, and shows the colour its own way
 * (the calendar dialog's custom-colour swatch). It is then also out of the
 * tab order and hidden from assistive technology, since that control is the
 * one the user reaches.
 */
function ColourInput({
	className,
	variant = 'default',
	...props
}: Omit<React.ComponentProps<'input'>, 'type'> & { variant?: 'default' | 'picker' }) {
	if (variant === 'picker') {
		return (
			<input type="color" data-slot="colour-input" aria-hidden tabIndex={-1} className={cn('sr-only', className)} {...props} />
		);
	}
	return (
		<input
			type="color"
			data-slot="colour-input"
			className={cn(
				'size-8 shrink-0 cursor-pointer rounded-md border border-border-control bg-surface-1 p-0.5 transition-[box-shadow] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:border-border-divider [&::-moz-color-swatch]:rounded-sm [&::-moz-color-swatch]:border-none [&::-webkit-color-swatch]:rounded-sm [&::-webkit-color-swatch]:border-none [&::-webkit-color-swatch-wrapper]:p-0',
				className
			)}
			{...props}
		/>
	);
}

export { ColourInput };
