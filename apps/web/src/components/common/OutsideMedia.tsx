import { Globe } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { hostOf, useOutsideMediaStore } from '@/lib/ui/outsideMedia';

export type OutsideKind = 'image' | 'video' | 'audio' | 'page' | 'diagram';

const WORDS: Record<OutsideKind, { title: string; load: string }> = {
	image: { title: 'Image', load: 'Load image' },
	video: { title: 'Video', load: 'Load video' },
	audio: { title: 'Audio', load: 'Load audio' },
	page: { title: 'Page', load: 'Load page' },
	diagram: { title: 'Diagram with images', load: 'Load diagram' }
};

/** Whether every one of these addresses may be fetched (none at all may). */
export function useAllowed(urls: string[]): boolean {
	return useOutsideMediaStore((s) => urls.every((u) => s.allowed.has(u)));
}

/**
 * Something that would be fetched from another site (CNT-9): a box naming the
 * site until the person asks for it, then `children`. `urls` are the outside
 * addresses `children` would fetch; with none, `children` show at once.
 * Spans throughout, because a picture sits inside a paragraph or a table cell.
 */
export function OutsideMedia({
	kind,
	urls,
	label,
	onShown,
	children
}: {
	kind: OutsideKind;
	urls: string[];
	/** The picture's own description, when it has one. */
	label?: string;
	/** Moves the focus once loaded, when what loads shows somewhere else than here (inside a link). */
	onShown?: () => void;
	children?: ReactNode;
}) {
	const allowed = useAllowed(urls);
	const allow = useOutsideMediaStore((s) => s.allow);
	const [pressed, setPressed] = useState(false);
	const shown = useRef<HTMLSpanElement>(null);
	const moveFocus = useRef(onShown);
	// The button that had the focus is gone once the media shows, so the focus moves to what replaced it.
	useEffect(() => {
		if (!pressed || !allowed) return;
		if (moveFocus.current) moveFocus.current();
		else shown.current?.focus();
	}, [pressed, allowed]);

	if (allowed)
		return pressed && children ? (
			<span ref={shown} tabIndex={-1} className="block">
				{children}
			</span>
		) : (
			children
		);

	const { title, load } = WORDS[kind];
	const hosts = [...new Set(urls.map(hostOf))].join(', ');
	return (
		<span
			data-slot="outside-media"
			className="border-border bg-surface-1 text-foreground my-1 inline-flex max-w-md flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border p-3 text-left align-top text-body whitespace-normal"
		>
			<Globe aria-hidden className="text-foreground-muted size-4 shrink-0" />
			<span className="flex min-w-0 flex-1 basis-48 flex-col">
				<span className="break-words">
					{title} from {hosts}
					{label ? `: ${label}` : ''}
				</span>
				{urls.map((url) => (
					<span key={url} title={url} className="text-foreground-muted line-clamp-2 font-mono text-dense break-all">
						{url}
					</span>
				))}
			</span>
			<Button
				type="button"
				variant="outline"
				size="sm"
				aria-label={`${load} from ${hosts}`}
				onClick={() => {
					setPressed(true);
					allow(urls);
				}}
			>
				{load}
			</Button>
		</span>
	);
}
