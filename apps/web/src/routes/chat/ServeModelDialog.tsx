import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2Icon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { ErrorDetails, errorText, toastFailure } from '@/components/common/failureToast';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle
} from '@/components/ui/dialog';
import { getModels } from '@/lib/apis';
import { checkServe, previewSwitch, type ServeJob, switchServe } from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { routePaths } from '@/routes/routePaths';
import type { ChatModel } from './useModels';

/** How often the load is checked, and how long it may take (the large MoE profiles take minutes on the laptop). */
export const LOAD_POLL_MS = 2000;
export const LOAD_LIMIT_MS = 15 * 60_000;

const JOB_WORDS: Record<ServeJob, (current: string | null) => string> = {
	tests: (current) => `The Tests run${current ? ` on ${current}` : ''} will stop.`,
	tune: () => 'The Tune sweep will stop; it can be resumed from the Tune page.',
	prescreen: () => 'The pre-screen will stop.'
};

type Phase =
	| { kind: 'ask' }
	| { kind: 'loading' }
	| { kind: 'failed'; message: string; error?: unknown }
	| { kind: 'unlisted' };

/**
 * "This model is not being served. Serve it now?" for a local model the
 * picker lists but the local connection does not (#1240, decisions 3, 4 and
 * 6 of docs/plans/local-models-in-picker.md).
 *
 * It names what Serve now stops: the model being served, any reply it is
 * writing, and each benchmark job running. Serve now switches the server and
 * waits for the model to load, then fetches the model list again and calls
 * `onServed`, so the chat changes to it. The parent keeps this mounted while
 * a load is under way, so closing the dialog (`open` false) does not stop the
 * load: the chat still switches when it finishes, and a toast says so.
 */
export function ServeModelDialog({
	model,
	open,
	onOpenChange,
	onServed,
	onDone,
	returnFocusTo
}: {
	model: ChatModel;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onServed: (id: string) => void;
	/** Called once nothing is under way any more (finished, failed while closed, or closed before starting). */
	onDone: () => void;
	/** Where focus goes when the dialog closes, when its opener has gone (the picker's list closes as it opens). */
	returnFocusTo?: () => HTMLElement | null;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const queryClient = useQueryClient();
	const profile = model.local?.profile ?? '';
	const [phase, setPhase] = useState<Phase>({ kind: 'ask' });
	const openRef = useRef(open);
	openRef.current = open;
	const onDoneRef = useRef(onDone);
	onDoneRef.current = onDone;
	// Unmounted (another model chosen, or the chat left): the load goes on, but this dialog stops following it.
	const gone = useRef(false);
	useEffect(
		() => () => {
			gone.current = true;
		},
		[]
	);

	const preview = useQuery({
		queryKey: ['serve-switch', profile],
		enabled: open && phase.kind === 'ask' && Boolean(profile),
		staleTime: 0,
		gcTime: 0,
		retry: false,
		queryFn: () => previewSwitch(token, profile)
	});

	// Closed with nothing under way: the parent can forget this model.
	useEffect(() => {
		if (!open && phase.kind !== 'loading') onDoneRef.current();
	}, [open, phase.kind]);

	const finish = (next: Phase) => {
		if (gone.current) return;
		setPhase(next);
		if (!openRef.current) {
			if (next.kind === 'failed') toastFailure(`${model.name} could not be served. ${next.message}`, next.error);
			if (next.kind === 'unlisted') toast.error(UNLISTED);
			onDoneRef.current();
		}
	};

	const serve = async () => {
		const jobs = preview.data?.jobs ?? [];
		setPhase({ kind: 'loading' });
		try {
			await switchServe(token, profile, jobs);
		} catch (error) {
			finish({ kind: 'failed', message: 'The server would not start it.', error });
			return;
		}
		const deadline = Date.now() + LOAD_LIMIT_MS;
		for (;;) {
			await new Promise((resolve) => setTimeout(resolve, LOAD_POLL_MS));
			if (gone.current) return;
			let check: { running?: boolean; profile?: string; ready?: boolean };
			try {
				check = await checkServe(token);
			} catch (error) {
				// A missed check (the backend restarting) is not a failed load: ask again.
				if (Date.now() < deadline) continue;
				finish({
					kind: 'failed',
					message: "The app's server stopped answering while it loaded. Its log is on the Server page.",
					error
				});
				return;
			}
			if (check.running && check.profile === profile && check.ready) break;
			if (!check.running) {
				finish({ kind: 'failed', message: 'The server stopped while it loaded. Its log is on the Server page.' });
				return;
			}
			if (Date.now() >= deadline) {
				finish({ kind: 'failed', message: 'It did not finish loading in 15 minutes. Its log is on the Server page.' });
				return;
			}
		}
		// The connections' cached lists are cleared too, so the new model is listed now.
		let listed: ChatModel[] = [];
		try {
			listed = ((await getModels(token, null, false, true)) ?? []) as ChatModel[];
		} catch {
			// The queries below fetch it again; the check that follows then sees an empty list.
		}
		void queryClient.invalidateQueries({ queryKey: ['models-all'] });
		void queryClient.invalidateQueries({ queryKey: ['models'] });
		if (gone.current) return;
		if (!listed.some((m) => m.id === model.id && m.local?.served)) {
			finish({ kind: 'unlisted' });
			return;
		}
		onServed(model.id);
		toast.success(`Now serving ${model.name}`);
		onOpenChange(false);
		onDoneRef.current();
	};

	const current = preview.data?.current ?? null;
	const jobs = preview.data?.jobs ?? [];
	const blocked = preview.data?.blocked ?? null;
	const serverPage = `${routePaths.benchmarksServe}?${new URLSearchParams({ profile })}`;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className="max-w-md"
				onCloseAutoFocus={(event) => {
					const target = returnFocusTo?.();
					if (!target?.isConnected) return;
					event.preventDefault();
					target.focus({ preventScroll: true });
				}}
			>
				<DialogHeader>
					<DialogTitle>This model is not being served. Serve it now?</DialogTitle>
					<DialogDescription>
						{model.name} runs on this machine's local server, which holds one model at a time.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-2 text-body" aria-live="polite">
					{phase.kind === 'ask' && preview.isPending && (
						<p className="flex items-center gap-2 text-foreground-muted">
							<Loader2Icon aria-hidden className="size-4 animate-spin" /> Checking what is being served…
						</p>
					)}
					{phase.kind === 'ask' && preview.isError && (
						<div>
							<p>Couldn't check what is being served. Try again, or use the Server page.</p>
							{errorText(preview.error) && <ErrorDetails detail={errorText(preview.error) ?? ''} />}
						</div>
					)}
					{phase.kind === 'ask' && preview.isSuccess && blocked && (
						<div>
							<p>
								It can't be served from here: something this app did not start is using the local server, such as a
								model left running by an earlier start of the app. Stop it in a terminal (pkill -f llama-server), then
								try again.
							</p>
							<ErrorDetails detail={blocked} />
						</div>
					)}
					{phase.kind === 'ask' && preview.isSuccess && !blocked && (
						<>
							<p>
								{current
									? `Serving it stops ${current.model}, and any reply it is writing.`
									: 'Nothing is being served now.'}
							</p>
							{jobs.map((job) => (
								<p key={job} className="text-warning">
									{JOB_WORDS[job](current?.model ?? null)}
								</p>
							))}
						</>
					)}
					{phase.kind === 'loading' && (
						<p className="flex items-center gap-2">
							<Loader2Icon aria-hidden className="size-4 animate-spin" /> Loading {model.name}. A large model can take a
							few minutes; the chat changes to it once it has loaded.
						</p>
					)}
					{phase.kind === 'failed' && (
						<div>
							<p>
								{model.name} could not be served. {phase.message}
							</p>
							{errorText(phase.error) && <ErrorDetails detail={errorText(phase.error) ?? ''} />}
						</div>
					)}
					{phase.kind === 'unlisted' && <p>{UNLISTED}</p>}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
						{phase.kind === 'loading' ? 'Keep chatting' : 'Cancel'}
					</Button>
					<Button type="button" variant="outline" asChild>
						<Link to={serverPage}>Open the Server page</Link>
					</Button>
					{phase.kind === 'ask' && preview.isError && (
						<Button type="button" onClick={() => void preview.refetch()}>
							Try again
						</Button>
					)}
					{phase.kind === 'failed' && (
						<Button type="button" onClick={() => setPhase({ kind: 'ask' })}>
							Try again
						</Button>
					)}
					{phase.kind === 'ask' && preview.isSuccess && !blocked && (
						<Button type="button" onClick={() => void serve()}>
							Serve now
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

const UNLISTED =
	'The model loaded, but the local connection does not list it. Check Admin > Settings > Connections, then choose it again.';
