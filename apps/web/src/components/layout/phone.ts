/** The longest short side of a phone's screen, in CSS px. The smallest tablet's is 744. */
const PHONE_SHORT_SIDE = 500;

/**
 * Whether this is a phone that says how it is held. Its screen decides, never
 * the window's shape: an open keyboard or a narrow split window changes nothing.
 * iOS keeps `screen.width` upright when turned, hence the smaller side.
 */
export function isPhone(): boolean {
	return (
		navigator.maxTouchPoints > 0 &&
		(window.matchMedia?.('(pointer: coarse)').matches ?? false) &&
		Math.min(window.screen.width, window.screen.height) < PHONE_SHORT_SIDE &&
		Boolean(window.screen.orientation?.type)
	);
}

/** Whether this is a phone held sideways (LAY-11). */
export const isSidewaysPhone = () => isPhone() && window.screen.orientation.type.startsWith('landscape');
