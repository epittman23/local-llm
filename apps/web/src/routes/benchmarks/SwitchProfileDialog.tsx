import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2Icon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ErrorDetails, errorText } from '@/components/common/failureToast';
import { FormField } from '@/components/settings/formFields';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle
} from '@/components/ui/dialog';
import { previewSwitch, switchServe } from '@/lib/apis/benchmarks';
import { errorMessage } from '@/lib/apis/errors';
import { useAuthStore } from '@/lib/stores/authStore';
import { ChoiceSelect } from './fields';
import { SwitchEffects } from './SwitchEffects';

/**
 * Serves another profile in place of the running one, from Serve: the chat
 * model picker's switch (#1240), with the same words for what it stops. It
 * closes once the new server has started; Serve then shows it loading.
 */
export function SwitchProfileDialog({
	open,
	onOpenChange,
	profiles,
	onSwitched,
	onFailed,
	returnFocusTo
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The profiles to choose from, the running one left out: name and label. */
	profiles: readonly (readonly [string, string])[];
	onSwitched: (profile: string) => void;
	/** A failed switch may still have stopped the old server, so what is served has to be asked again. */
	onFailed: () => void;
	/** Where focus goes on closing: the button that opened this may have gone with the old server. */
	returnFocusTo: () => HTMLElement | null;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const [profile, setProfile] = useState('');
	const gone = useRef(false);
	useEffect(() => {
		gone.current = false;
		return () => {
			gone.current = true;
		};
	}, []);

	const preview = useQuery({
		queryKey: ['serve-switch', profile],
		enabled: open && Boolean(profile),
		staleTime: 0,
		gcTime: 0,
		retry: false,
		queryFn: () => previewSwitch(token, profile)
	});
	const change = useMutation({
		mutationFn: () => switchServe(token, profile, preview.data?.jobs ?? []),
		onSuccess: () => {
			// The page was left meanwhile: nothing is there to follow the new server.
			if (gone.current) return;
			onSwitched(profile);
			close();
		},
		// A job may have started since, or the old server stopped: ask again what a second try would do.
		onError: () => {
			onFailed();
			void preview.refetch();
		}
	});
	const close = () => {
		onOpenChange(false);
		setProfile('');
		change.reset();
	};
	const ready = Boolean(profile) && preview.isSuccess && !preview.isFetching && !preview.data.blocked;

	return (
		<Dialog open={open} onOpenChange={(next) => !next && !change.isPending && close()}>
			<DialogContent
				className="max-w-md"
				showCloseButton={!change.isPending}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					returnFocusTo()?.focus();
				}}
			>
				<DialogHeader>
					<DialogTitle>Switch profile</DialogTitle>
					<DialogDescription>
						The local server holds one model at a time. The new one starts with its profile’s own settings, without
						overrides.
					</DialogDescription>
				</DialogHeader>
				<FormField id="switch-profile" label="Serve instead">
					{(props) => (
						<ChoiceSelect
							{...props}
							value={profile}
							onChange={(next) => {
								change.reset();
								setProfile(next);
							}}
							disabled={change.isPending}
							placeholder="Choose a profile"
							options={profiles}
						/>
					)}
				</FormField>
				<div className="flex flex-col gap-2 text-body" aria-live="polite">
					{profile && preview.isPending && (
						<p className="text-foreground-muted flex items-center gap-2">
							<Loader2Icon aria-hidden className="size-4 animate-spin" /> Checking what is being served…
						</p>
					)}
					{preview.isError && (
						<div>
							<p>Couldn't check what is being served.</p>
							{errorText(preview.error) && <ErrorDetails detail={errorText(preview.error) ?? ''} />}
						</div>
					)}
					{change.isError && (
						<div role="alert" className="text-danger">
							<p>The switch did not finish: {errorMessage(change.error)}</p>
						</div>
					)}
					{profile && preview.data && <SwitchEffects preview={preview.data} />}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={close} disabled={change.isPending}>
						Cancel
					</Button>
					{preview.isError ? (
						<Button type="button" onClick={() => void preview.refetch()} disabled={preview.isFetching}>
							Try again
						</Button>
					) : (
						<Button
							type="button"
							onClick={() => change.mutate()}
							disabled={!ready || change.isPending}
							aria-busy={change.isPending || undefined}
						>
							{change.isPending ? 'Switching…' : 'Switch profile'}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
