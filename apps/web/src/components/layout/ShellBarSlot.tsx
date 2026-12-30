import { createContext, type ReactNode, useContext, useEffect } from 'react';
import { createPortal } from 'react-dom';

/**
 * The place in the phone's app bar, after the page's name, where a page puts
 * its own buttons (#1091), so a phone has one header row, not two. AppShell
 * provides the element; null where there is none (outside the shell, before
 * the bar mounts).
 */
export const ShellBarSlotContext = createContext<HTMLElement | null>(null);

/** Renders `children` into the phone bar's slot, or nothing where there is no slot. */
export function ShellBarPortal({ children }: { children: ReactNode }) {
	const slot = useContext(ShellBarSlotContext);
	return slot ? createPortal(children, slot) : null;
}

/**
 * The phone bar's middle, for a page that names itself there (the chat: its
 * title over its model). While one does, the bar leaves out the mark, the
 * route's name and New chat. `claim` says whether a page is using it.
 */
export const ShellBarHeadingContext = createContext<{
	element: HTMLElement | null;
	claim: (used: boolean) => void;
} | null>(null);

/** Renders `children` as the phone bar's heading, or nothing where there is no bar. */
export function ShellBarHeading({ children }: { children: ReactNode }) {
	const heading = useContext(ShellBarHeadingContext);
	const claim = heading?.claim;
	useEffect(() => {
		claim?.(true);
		return () => claim?.(false);
	}, [claim]);
	return heading?.element ? createPortal(children, heading.element) : null;
}
