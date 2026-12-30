import { WifiOffIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useUpdateStore } from '@/lib/desktop/updates';
import { useConnectionStore } from '@/lib/socket/connectionStore';

/**
 * The live connection is down (FBK-1): a condition that lasts gets a message
 * that lasts, not a toast that expires while it is still true. It shows for
 * as long as SocketProvider reports the connection lost and leaves when it
 * is back. Fixed at the top of the viewport over the page, below the phone's
 * app bar and the page's header (`--top-band-bottom`, from AppShell), so the app's own full-height
 * layout is not pushed down and the bar's menu button stays reachable; the
 * polite live region is always in the document so a screen reader announces
 * the message when it appears. While it shows, `--connection-banner-space`
 * on <html> holds its height plus a gap, so toasts on a phone start below it.
 */
export function ConnectionBanner() {
	// While an update replaces the server, its own notice says why it does not answer.
	const updating = useUpdateStore((state) => state.update.status === 'applying');
	const lost = useConnectionStore((state) => state.lost) && !updating;
	const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
	const banner = useRef<HTMLParagraphElement>(null);
	useEffect(() => {
		const element = banner.current;
		if (!lost || !element) return;
		const root = document.documentElement;
		const measure = () =>
			root.style.setProperty('--connection-banner-space', `${Math.ceil(element.offsetHeight) + 8}px`);
		measure();
		// It wraps to two lines on a narrow or zoomed screen.
		const resize = new ResizeObserver(measure);
		resize.observe(element);
		return () => {
			resize.disconnect();
			root.style.removeProperty('--connection-banner-space');
		};
	}, [lost]);
	return (
		<div
			aria-live="polite"
			className="pointer-events-none fixed inset-x-0 top-[calc(max(var(--top-band-bottom,0px),var(--safe-top,0px))+0.5rem)] z-40 flex justify-center px-4"
		>
			{lost && (
				<p
					ref={banner}
					className="border-border-divider bg-surface-2 text-dense text-foreground flex max-w-full items-center gap-2 rounded-full border px-3 py-1 shadow-lg"
				>
					<WifiOffIcon aria-hidden className="text-warning size-4 shrink-0" />
					<span className="min-w-0">
						{offline ? 'This computer is offline.' : "Can't reach the server."} Reconnecting…
					</span>
				</p>
			)}
		</div>
	);
}
