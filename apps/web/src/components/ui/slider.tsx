import type * as React from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { Slider as SliderPrimitive } from 'radix-ui';

/**
 * The shared slider (FRM-4): one value between `min` and `max`, set by
 * dragging, clicking the track or the keyboard (arrows a step, Page Up and
 * Page Down ten, Home and End the ends). It replaces `<input type="range">`.
 *
 * It shows a value as a native range does, without calling `onValueChange`:
 * a numeric string as its number, one off the step grid at the nearest step,
 * one outside `min` to `max` at the nearer end, and anything that is not a
 * number (a setting not yet set, '') at the middle. The thumb is the
 * `role="slider"` element, so `id`, `aria-label`, `aria-labelledby` and
 * `aria-describedby` given here land there. Name it with `aria-label` or
 * `aria-labelledby`: the thumb is a span, which a `<label htmlFor>` cannot
 * name. Its colours are tokens (COL-4): the track's edge is
 * `--border-control`, the filled part and the thumb's ring are the brand,
 * and a disabled slider (ACT-5) turns the disabled grey.
 *
 * A disabled `<fieldset>` around it disables it too, as it would a native
 * range: Radix draws the slider with spans, which a fieldset does not reach
 * (the settings forms that save at once hold their fields that way).
 */
function Slider({
	value,
	onValueChange,
	min = 0,
	max = 100,
	step = 1,
	disabled,
	className,
	id,
	'aria-label': ariaLabel,
	'aria-labelledby': ariaLabelledby,
	'aria-describedby': ariaDescribedby,
	...props
}: Omit<
	React.ComponentProps<typeof SliderPrimitive.Root>,
	'ref' | 'value' | 'defaultValue' | 'onValueChange' | 'onValueCommit'
> & {
	value: number | string | null | undefined;
	onValueChange: (value: number) => void;
}) {
	const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	const root = useRef<HTMLSpanElement>(null);
	const fieldsetDisabled = useDisabledFieldset(root);
	const shown = typeof n === 'number' && Number.isFinite(n) ? onStep(n, min, max, step) : (min + max) / 2;
	return (
		<SliderPrimitive.Root
			ref={root}
			data-slot="slider"
			min={min}
			max={max}
			step={step}
			disabled={disabled || fieldsetDisabled}
			value={[shown]}
			onValueChange={([next]) => {
				if (next !== undefined) onValueChange(next);
			}}
			className={cn(
				// LAY-3: the row is 20px tall, and the thumb answers a larger area below.
				'relative flex h-5 w-full touch-none items-center select-none data-disabled:cursor-not-allowed',
				className
			)}
			{...props}
		>
			<SliderPrimitive.Track
				data-slot="slider-track"
				className="relative h-1.5 w-full grow overflow-hidden rounded-full border border-border-control bg-surface-3 data-disabled:border-border-divider"
			>
				<SliderPrimitive.Range
					data-slot="slider-range"
					className="absolute h-full bg-primary data-disabled:bg-foreground-disabled"
				/>
			</SliderPrimitive.Track>
			<SliderPrimitive.Thumb
				data-slot="slider-thumb"
				id={id}
				aria-label={ariaLabel}
				aria-labelledby={ariaLabelledby}
				aria-describedby={ariaDescribedby}
				className="relative block size-4 shrink-0 cursor-pointer rounded-full border-2 border-primary bg-primary-foreground transition-[box-shadow] outline-none after:absolute after:-inset-2 pointer-coarse:after:-inset-3.5 focus-visible:ring-3 focus-visible:ring-ring/50 data-disabled:cursor-not-allowed data-disabled:border-foreground-disabled"
			/>
		</SliderPrimitive.Root>
	);
}

/** `value` as a native range shows it: at the nearest step from `min`, within `min` to `max`. */
function onStep(value: number, min: number, max: number, step: number): number {
	const clamped = Math.min(max, Math.max(min, value));
	if (!(step > 0)) return clamped;
	const decimals = Math.max(decimalsOf(step), decimalsOf(min));
	const snapped = Number((min + Math.round((clamped - min) / step) * step).toFixed(decimals));
	return snapped > max ? Number((snapped - step).toFixed(decimals)) : snapped;
}

function decimalsOf(n: number): number {
	return (String(n).split('.')[1] ?? '').length;
}

/** Whether a `<fieldset>` around `ref` is disabled, kept current as its `disabled` changes. */
function useDisabledFieldset(ref: React.RefObject<HTMLElement | null>): boolean {
	const [disabled, setDisabled] = useState(false);
	useLayoutEffect(() => {
		const fieldsets: HTMLFieldSetElement[] = [];
		for (let f = ref.current?.closest('fieldset'); f; f = f.parentElement?.closest('fieldset')) fieldsets.push(f);
		if (fieldsets.length === 0) return;
		const check = () => setDisabled(fieldsets.some((f) => f.disabled));
		check();
		const observer = new MutationObserver(check);
		for (const f of fieldsets) observer.observe(f, { attributes: true, attributeFilter: ['disabled'] });
		return () => observer.disconnect();
	}, [ref]);
	return disabled;
}

export { Slider };
