import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Smartphone } from 'lucide-react';
import { isSidewaysPhone } from './phone';

const swallow = (e: Event) => {
	e.stopPropagation();
	// The press would take the focus, and a field that saves on blur would save.
	if (e.type === 'mousedown') e.preventDefault();
};

/**
 * LAY-11: a phone is used upright. Safari offers a web app no way to lock the
 * screen, so a phone turned sideways gets this over the page. The page stays
 * mounted underneath, in its phone layout (`useMediaQuery`), and focus is left
 * where it is, so typed text, an open menu or dialog and a streaming reply are
 * as they were on turning back. An open select closes, as Radix closes it
 * whenever the window changes size. Nothing under it is made inert: someone whose phone is fixed
 * sideways can still use the app with a screen reader (WCAG 1.3.4).
 */
export function UprightScreen() {
	const [sideways, setSideways] = useState(isSidewaysPhone);
	const [box, setBox] = useState<HTMLDivElement | null>(null);

	useEffect(() => {
		const check = () => setSideways(isSidewaysPhone());
		const { orientation } = window.screen;
		orientation?.addEventListener?.('change', check);
		window.addEventListener('resize', check);
		return () => {
			orientation?.removeEventListener?.('change', check);
			window.removeEventListener('resize', check);
		};
	}, []);

	// A tap here must not reach the document, where an open menu or dialog takes it for a tap outside and closes.
	useEffect(() => {
		if (!box) return;
		const types = ['pointerdown', 'mousedown', 'touchstart', 'click'] as const;
		for (const type of types) box.addEventListener(type, swallow);
		return () => {
			for (const type of types) box.removeEventListener(type, swallow);
		};
	}, [box]);

	if (!sideways) return null;
	return createPortal(
		<div
			ref={setBox}
			role="alert"
			data-testid="upright-screen"
			className="bg-page text-foreground-strong pointer-events-auto fixed inset-0 z-[100] flex flex-col items-center justify-center gap-3 p-6 text-center"
		>
			<Smartphone aria-hidden className="text-foreground-muted size-8" />
			<p className="text-title font-title tracking-tight">Turn your phone upright</p>
			<p className="text-foreground-muted">Your page is as you left it.</p>
		</div>,
		document.body
	);
}
