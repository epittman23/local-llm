import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * The shared text field (FRM-1, FRM-4).
 *
 * `variant="bare"` is the text field inside a composite field (A11Y-1): a box
 * marked `data-composite-field` that draws the edge, the fill and the focus
 * outline around it and something else (an icon, a show button). The bare
 * field draws none of them, fills the box's height, and takes its type size
 * from its caller; its placeholder is still muted text (COL-2), and while
 * disabled its text is the disabled grey (ACT-5). A field that stands in for
 * the text it edits, inline (a note's title, a rename in a list row), is bare
 * too, and shows the plain A11Y-1 outline when it takes keyboard focus.
 */
function Input({
	className,
	type,
	variant = 'default',
	...props
}: React.ComponentProps<'input'> & { variant?: 'default' | 'bare' }) {
	if (variant === 'bare') {
		return (
			<input
				type={type}
				data-slot="input-bare"
				className={cn(
					'h-full w-full min-w-0 bg-transparent placeholder:text-foreground-muted disabled:cursor-not-allowed disabled:text-foreground-disabled',
					className
				)}
				{...props}
			/>
		);
	}
	return (
		<input
			type={type}
			data-slot="input"
			className={cn(
				'h-9 w-full min-w-0 rounded-lg border border-input bg-transparent px-3 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-body dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40',
				className
			)}
			{...props}
		/>
	);
}

export { Input };
