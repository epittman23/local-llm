import { CircleArrowUpIcon, CircleCheckIcon, Loader2Icon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { pageTopBottom } from '@/components/layout/topBand';
import { Button } from '@/components/ui/button';
import { getRunningWork, type RunningWork } from '@/lib/apis/running';
import { stopsModel, type UpdateState, updatesBridge, useUpdateStore, whatUpdatingEnds } from '@/lib/desktop/updates';
import { useAuthStore } from '@/lib/stores/authStore';
import { hasUnsavedWork } from '@/lib/ui/unsavedWork';

/** Set just before an update reloads this page, so the page after it can say that it worked. */
const APPLYING_KEY = 'lllm-update-applying';

/**
 * The desktop app's "Update available" (FBK-5): a small lasting notice at the
 * top right, under the page's header, while the app has an update to offer.
 * Pressing it updates, after a question when that would end or lose
 * something. Nothing renders in a browser.
 */
export function UpdateNotice() {
	const update = useUpdateStore((s) => s.update);
	const token = useAuthStore((s) => s.token) ?? '';
	const [asking, setAsking] = useState<{ offer: number; ends: string[]; work: RunningWork | null } | null>(null);
	const [checking, setChecking] = useState(false);

	useEffect(() => {
		const bridge = updatesBridge();
		if (!bridge) return;
		let told = false;
		const show = (next: UpdateState) => useUpdateStore.setState({ update: next });
		const stop = bridge.onChange((next) => {
			told = true;
			show(next);
		});
		void bridge
			.get()
			.then((now) => {
				// Anything sent meanwhile is newer than this answer.
				if (!told) show(now);
				const applied = sessionStorage.getItem(APPLYING_KEY) !== null;
				sessionStorage.removeItem(APPLYING_KEY);
				if (applied && now.status === 'none') toast.success('local-llm was updated');
			})
			// Refused for a server the app does not start: it has no updates to offer.
			.catch(() => {});
		return stop;
	}, []);

	useEffect(() => {
		if (update.status === 'failed') sessionStorage.removeItem(APPLYING_KEY);
	}, [update.status]);

	const apply = () => {
		setAsking(null);
		if (update.status === 'updated') {
			window.location.reload();
			return;
		}
		sessionStorage.setItem(APPLYING_KEY, '1');
		void updatesBridge()?.apply(update.offer);
	};

	const ask = async () => {
		if (checking) return;
		// The server is down already, or this window only has to load the page it is behind on.
		const reloadsOnly = update.effect === 'page' || update.status === 'updated' || update.needsRestart === true;
		let work: RunningWork | null = null;
		if (!reloadsOnly) {
			setChecking(true);
			work = await getRunningWork(token).catch(() => null);
			setChecking(false);
			// Another offer came while the server was asked: what was clicked is no longer what is shown.
			if (useUpdateStore.getState().update.offer !== update.offer) return;
		}
		const ends = whatUpdatingEnds(reloadsOnly ? { ...update, effect: 'page' } : update, work, hasUnsavedWork());
		if (ends.length === 0) apply();
		else setAsking({ offer: update.offer, ends, work });
	};

	const reloading = update.status === 'updated';
	return (
		<>
			<Placed shown={update.status !== 'none'}>
				<UpdateNoticeCard
					update={update}
					checking={checking}
					onUpdate={() => void ask()}
					onDismiss={() => void updatesBridge()?.dismiss(update.offer)}
					onOpenLog={() => void updatesBridge()?.openLog()}
				/>
			</Placed>
			<ConfirmDialog
				open={asking !== null && asking.offer === update.offer}
				onOpenChange={(open) => {
					if (!open) setAsking(null);
				}}
				title={reloading ? 'Reload this window?' : 'Update local-llm now?'}
				confirmLabel={reloading ? 'Reload Anyway' : 'Update Anyway'}
				destructive
				onConfirm={apply}
			>
				<p>{reloading ? 'Reloading loses:' : 'Updating now stops or loses:'}</p>
				<ul className="my-2 list-disc pl-5">
					{asking?.ends.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
				{asking?.work?.served && !stopsModel(update) && <p>The served model, {asking.work.served}, keeps running.</p>}
			</ConfirmDialog>
		</>
	);
}

/** Holds the notice at the top right, below the page's header and, while it shows, the connection banner. */
function Placed({ shown, children }: { shown: boolean; children: React.ReactNode }) {
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const element = box.current;
		if (!shown || !element) return;
		const root = document.documentElement;
		let frame = 0;
		const measure = () => {
			frame = 0;
			element.style.setProperty('--page-top', `${pageTopBottom()}px`);
			// Toasts start below it on a phone (components/ui/sonner.tsx).
			root.style.setProperty('--update-notice-space', `${Math.ceil(element.offsetHeight) + 8}px`);
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(measure);
		};
		measure();
		const resize = new ResizeObserver(schedule);
		resize.observe(element);
		const mutations = new MutationObserver(schedule);
		mutations.observe(document.body, { childList: true, subtree: true });
		document.addEventListener('scroll', schedule, { capture: true, passive: true });
		window.addEventListener('resize', schedule);
		return () => {
			resize.disconnect();
			mutations.disconnect();
			document.removeEventListener('scroll', schedule, { capture: true });
			window.removeEventListener('resize', schedule);
			if (frame) cancelAnimationFrame(frame);
			root.style.removeProperty('--update-notice-space');
		};
	}, [shown]);
	return (
		<div
			aria-live="polite"
			className="pointer-events-none fixed inset-x-0 top-[calc(max(var(--top-band-bottom,0px),var(--page-top,0px))+var(--connection-banner-space,0px)+0.5rem)] z-40 flex justify-end px-4"
			ref={box}
		>
			{shown && children}
		</div>
	);
}

const TITLES: Record<Exclude<UpdateState['status'], 'none' | 'applying'>, string> = {
	available: 'Update available',
	failed: 'The update failed',
	updated: 'local-llm was updated'
};

/** The notice itself, in each of its states; /ui shows them. */
export function UpdateNoticeCard({
	update,
	checking = false,
	onUpdate,
	onDismiss,
	onOpenLog
}: {
	update: UpdateState;
	checking?: boolean;
	onUpdate: () => void;
	onDismiss: () => void;
	onOpenLog: () => void;
}) {
	const { status, effect, needsRestart } = update;
	if (status === 'none') return null;
	const box =
		'border-border-divider bg-surface-2 text-dense text-foreground pointer-events-auto max-w-full rounded-panel border p-1 shadow-lg';
	if (status === 'applying') {
		return (
			<p className={`${box} flex items-center gap-2 px-3 py-2`}>
				<Loader2Icon aria-hidden className="text-primary size-4 shrink-0 animate-spin motion-reduce:animate-none" />
				{`${update.step ?? 'Updating'}…`}
			</p>
		);
	}
	const canUpdate = status === 'available' && effect !== 'blocked' && effect !== 'desktop';
	const message =
		effect === 'desktop' && status === 'available'
			? 'The desktop app itself has changed. Get the latest changes, then rebuild and reinstall it.'
			: status === 'updated'
				? 'This window still shows the version from before.'
				: (update.message ??
					(canUpdate && update.desktop
						? 'Part of it is in the desktop app itself, which you have to rebuild and reinstall.'
						: undefined));
	const Icon = checking
		? Loader2Icon
		: status === 'failed'
			? TriangleAlertIcon
			: status === 'updated'
				? CircleCheckIcon
				: CircleArrowUpIcon;
	const spin = checking ? 'animate-spin motion-reduce:animate-none' : '';
	const tone = status === 'failed' ? 'text-destructive' : status === 'updated' ? 'text-success' : 'text-primary';
	return (
		<div className={`${box} ${message ? 'w-80' : ''}`}>
			<div className="flex items-center justify-between gap-1">
				{canUpdate ? (
					// Stays in place while the server is asked, so the dialog gives focus back to it.
					<Button variant="ghost" size="sm" aria-busy={checking} onClick={onUpdate}>
						<Icon aria-hidden className={`${tone} ${spin}`} />
						{checking ? 'Checking what is running…' : TITLES[status]}
					</Button>
				) : (
					<p className="font-strong flex min-h-7 items-center gap-1 px-2.5">
						<Icon aria-hidden className={`${tone} ${spin} size-3.5 shrink-0`} />
						{TITLES[status]}
					</p>
				)}
				{/* With the server down there is nothing to go back to. */}
				{!needsRestart && (
					<Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={onDismiss}>
						<XIcon aria-hidden />
					</Button>
				)}
			</div>
			{message && <p className="text-foreground-muted px-2.5 pb-2 break-words">{message}</p>}
			{(status === 'failed' || status === 'updated') && (
				<div className="flex flex-wrap justify-end gap-2 px-2.5 pb-2">
					{status === 'failed' && (
						<Button variant="ghost" size="sm" onClick={onOpenLog}>
							Open log
						</Button>
					)}
					<Button variant="outline" size="sm" onClick={onUpdate}>
						{status === 'updated' ? 'Reload' : needsRestart ? 'Restart local-llm' : 'Try again'}
					</Button>
				</div>
			)}
		</div>
	);
}
