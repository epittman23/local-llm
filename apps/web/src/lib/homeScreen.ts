/** Whether the page runs as an installed app, opened from its home screen icon. */
export function isInstalledApp(): boolean {
	return (
		(window.matchMedia?.('(display-mode: standalone)').matches ?? false) ||
		(navigator as Navigator & { standalone?: boolean }).standalone === true
	);
}

/** An iPhone or iPad. An iPad says it is a Mac, but no Mac has a touch screen. */
export function isAppleTouch(): boolean {
	return (
		/iPhone|iPad|iPod/.test(navigator.userAgent) ||
		(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
	);
}

/**
 * How to add the app to this phone's or tablet's home screen, or null where
 * there is nothing to do: already installed, or not a touch device. Written
 * out because iOS gives a page no way to offer it (docs/plans/mobile-app.md).
 */
export function homeScreenSteps(): string | null {
	if (isInstalledApp()) return null;
	if (isAppleTouch()) return 'In Safari, tap Share, then Add to Home Screen.';
	if (/Android/.test(navigator.userAgent)) return "In Chrome, open the browser's menu, then tap Add to Home screen.";
	return null;
}
