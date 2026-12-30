import { useEffect } from 'react';

/** Less than this is a browser bar moving, not a keyboard. */
const KEYBOARD_MIN = 120;

/**
 * How much of the page's bottom the on-screen keyboard covers, in px. A phone
 * lays the keyboard over the page and shrinks only the visual viewport.
 * Pinching to zoom shrinks it too, so a zoomed page counts as no keyboard.
 */
export function keyboardInset(viewport: Pick<VisualViewport, 'height' | 'scale'>, pageHeight: number): number {
	if (viewport.scale > 1.01) return 0;
	const covered = Math.round(pageHeight - viewport.height);
	return covered >= KEYBOARD_MIN ? covered : 0;
}

/**
 * Keeps `--keyboard-inset` on <html> (LAY-8), so the message box sits above
 * the keyboard. iOS also scrolls the whole page up to the focused field, which
 * would push the app bar off the top; the shell fits by then, so it goes back.
 */
export function useKeyboardInset() {
	useEffect(() => {
		const viewport = window.visualViewport;
		if (!viewport) return;
		const root = document.documentElement;
		const measure = () => {
			const inset = keyboardInset(viewport, window.innerHeight);
			root.style.setProperty('--keyboard-inset', `${inset}px`);
			if (inset && window.scrollY) window.scrollTo(0, 0);
		};
		measure();
		viewport.addEventListener('resize', measure);
		viewport.addEventListener('scroll', measure);
		return () => {
			viewport.removeEventListener('resize', measure);
			viewport.removeEventListener('scroll', measure);
			root.style.removeProperty('--keyboard-inset');
		};
	}, []);
}
