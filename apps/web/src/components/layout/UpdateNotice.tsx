import { CircleArrowUpIcon, CircleCheckIcon, Loader2Icon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { pageTopBottom } from '@/components/layout/topBand';
import { Button } from '@/components/ui/button';
import { getRunningWork, type RunningWork } from '@/lib/apis/running';
import {
	type Agreed,
	endsMore,
	stopsModel,
	type UpdateState,
	updatesBridge,
	useUpdateStore,
	whatUpdatingEnds
} from '@/lib/desktop/updates';
import { useAuthStore } from '@/lib/stores/authStore';
import { unsavedWork } from '@/lib/ui/unsavedWork';

/** Set just before an updated page reloads itself, so the page after it can say that it worked. */
const UPDATED_KEY = 'lllm-updated';

function reload() {
	sessionStorage.setItem(UPDATED_KEY, '1');
	window.location.reload();
}

/**
 * The desktop app's "Update available" (FBK-5): a small lasting notice at the
 * top right, under the page's header, while the app has an update to offer.
 * Pressing it updates, after a question when that would end or lose
 * something. Nothing renders in a browser.
 */
export function UpdateNotice() {
	const update = useUpdateStore((s) => s.update);
	const token = useAuthStore((s) => s.token) ?? '';
	const [asking, setAsking] = useState<(Agreed & { offer: number }) | null>(null);
	const [checking, setChecking] = useState(false);
	/** What this window agreed to end when it started the update under way; null when it started none. */
	const agreed = useRef<Agreed | null>(null);

	useEffect(() => {
		const bridge = updatesBridge();
		if (!bridge) return;
		if (sessionStorage.getItem(UPDATED_KEY)) {
			sessionStorage.removeItem(UPDATED_KEY);
			toast.success('local-llm was updated');
		}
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
			})
			// Refused for a server the app does not start: it has no updates to offer.
			.catch(() => {});
		return stop;
	}, []);

	const apply = (accepted: Agreed) => {
		setAsking(null);
		if (update.status === 'updated') {
			reload();
			return;
		}
		agreed.current = accepted;
		void updatesBridge()?.apply(update.offer);
	};

	/** Updates, after a question unless nothing ends but what `accepted` names already. */
	const ask = async (accepted: Agreed = { ends: [], work: null }) => {
		if (checking) return;
		let ends: string[];
		let more: boolean;
		let work: RunningWork | null = null;
		if (update.status === 'updated') {
			ends = unsavedWork();
			more = ends.length > 0;
		} else {
			if (update.effect !== 'page' && !update.needsRestart) {
				setChecking(true);
				work = await getRunningWork(token).catch(() => null);
				setChecking(false);
				// Another offer came while the server was asked: what was clicked is no longer what is shown.
				if (useUpdateStore.getState().update.offer !== update.offer) return;
			}
			// Asked anew: a window may have opened or closed since the offer was sent.
			const now = await updatesBridge()
				?.get()
				.catch(() => undefined);
			const current = { ...update, otherWindows: now?.otherWindows };
			ends = whatUpdatingEnds(current, work);
			more = endsMore(current, work, accepted);
		}
		if (!more) apply({ ends, work });
		else setAsking({ offer: update.offer, ends, work });
	};

	const askAgain = useEffectEvent((accepted: Agreed) => void ask(accepted));
	useEffect(() => {
		const accepted = agreed.current;
		if (!accepted || update.status === 'applying' || update.status === 'none') return;
		agreed.current = null;
		// This page stayed in use while the update was built: something may have begun since.
		if (update.status === 'available' && update.built) askAgain(accepted);
		// In place. A page with work a reload would lose keeps it, and offers Reload instead.
		if (update.status === 'updated' && unsavedWork().length === 0) reload();
	}, [update]);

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
				onConfirm={() => {
					if (asking) apply(asking);
				}}
			>
				<p>{reloading ? 'Reloading loses:' : 'Updating now stops or loses:'}</p>
				<ul className="my-2 list-disc pl-5 text-left">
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
