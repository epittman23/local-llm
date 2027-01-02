import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ActivityIcon, CircleAlertIcon, CircleDashedIcon, LoaderCircleIcon, PlayIcon, SquareIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { LoadFailed } from '@/components/common/LoadFailed';
import { Spinner } from '@/components/common/Spinner';
import { Disclosure, FormField } from '@/components/settings/formFields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StatusNotice } from '@/components/ui/status-notice';
import { type EmbedderStatus, getEmbedderStatus, startEmbedder, stopEmbedder } from '@/lib/apis/benchmarks';
import { listEmbeddingProfiles } from '@/lib/apis/benchmarks/profiles';
import { errorMessage } from '@/lib/apis/errors';
import { useAuthStore } from '@/lib/stores/authStore';
import { chipState } from './BenchmarksLayout';
import { ChoiceSelect } from './fields';
import { ServeLog } from './ServeLog';
import { CopyText, Fact, Facts, Panel } from './serverParts';
import { useBenchmarksStatus } from './useBenchmarksStatus';

const POLL_MS = 5000;
const LOADING_POLL_MS = 1500;
/** Its profile in the address (NAV-1); `profile` is the chat model's. */
const PARAM = 'embed';

/**
 * The embedding model on the Server page: a second llama-server, beside the
 * chat model and apart from it (docs/plans/benchmarks.md, phase 6). The
 * server refuses to start it during any benchmark job, and to stop it during
 * a retrieval run, so the buttons wait for the same.
 */
export function EmbeddingPanel() {
	const token = useAuthStore((state) => state.token) ?? '';
	const queryClient = useQueryClient();
	const [params, setParams] = useSearchParams();
	const [failure, setFailure] = useState('');
	const button = useRef<HTMLButtonElement>(null);

	const statusQuery = useQuery({
		queryKey: ['embedder'],
		queryFn: () => getEmbedderStatus(token),
		enabled: !!token,
		refetchInterval: (query) => (query.state.data?.running && !query.state.data.ready ? LOADING_POLL_MS : POLL_MS)
	});
	const profilesQuery = useQuery({
		queryKey: ['profiles', 'embedding'],
		queryFn: () => listEmbeddingProfiles(token),
		enabled: !!token
	});
	const jobs = useBenchmarksStatus();
	const job = chipState(jobs);
	const retrieving = jobs.retrieval?.active === true;

	const status = statusQuery.data;
	const running = status?.running === true;
	const entries = profilesQuery.data ?? [];
	const names = entries.map((e) => e.profile.name);
	const wanted = params.get(PARAM) ?? '';
	const chosen = names.includes(wanted) ? wanted : (names[0] ?? '');
	const shown = entries.find((e) => e.profile.name === (running ? status?.profile : chosen));

	const refresh = () => queryClient.invalidateQueries({ queryKey: ['embedder'] });
	const change = useMutation({
		mutationFn: async () => {
			if (running) await stopEmbedder(token);
			else await startEmbedder(token, chosen);
		},
		onMutate: () => setFailure(''),
		onSuccess: refresh,
		onError: (err) => {
			setFailure(`Couldn't ${running ? 'stop' : 'start'} the embedding model: ${errorMessage(err)}`);
			void refresh();
		}
	});

	const busy = change.isPending;
	// A disabled button loses focus, so it is given back once the button works again.
	const pressed = useRef(false);
	const idle = !busy && !!status;
	useEffect(() => {
		if (!idle || !pressed.current) return;
		pressed.current = false;
		if (document.activeElement === document.body) button.current?.focus();
	}, [idle]);
	const waitsFor = running ? (retrieving ? job : null) : job;
	const words = running
		? { act: 'Stop embedding model', doing: 'Stopping…' }
		: { act: 'Serve embedding model', doing: 'Starting…' };

	return (
		<Panel
			id="embedding-model"
			title="Embedding model"
			description={`Optional. A second server beside the chat model${status ? `, on port ${status.port}` : ''}.${
				shown?.version.ngl === 0 ? ' It runs on the CPU only, so it takes no VRAM from the chat model.' : ''
			}`}
			action={
				<Button
					ref={button}
					variant="outline"
					onClick={() => {
						pressed.current = true;
						change.mutate();
					}}
					disabled={busy || !status || !!waitsFor || (!running && !chosen)}
					aria-busy={busy || undefined}
				>
					{busy ? (
						<Spinner className="size-3.5" />
					) : running ? (
						<SquareIcon aria-hidden data-icon="inline-start" />
					) : (
						<PlayIcon aria-hidden data-icon="inline-start" />
					)}
					{busy ? words.doing : words.act}
				</Button>
			}
		>
			{failure && (
				<p role="alert" className="text-danger text-dense flex items-start gap-1.5">
					<CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
					{failure}
				</p>
			)}
			{statusQuery.isError && (
				<LoadFailed
					what="the embedding model’s state"
					error={statusQuery.error}
					onRetry={() => statusQuery.refetch()}
					retrying={statusQuery.isFetching}
				/>
			)}
			{waitsFor && (
				<p className="text-foreground-muted text-dense">
					{waitsFor.label}. The embedding model can be {running ? 'stopped' : 'served'} when it ends.
				</p>
			)}
			{status?.ended && !busy && (
				<StatusNotice tone="danger" title="The embedding model stopped on its own">
					<p>It may have failed to load. The end of its log, below, says why.</p>
				</StatusNotice>
			)}
			{running && status ? (
				<Facts>
					<Fact label="State">
						<State ready={status.ready} />
						<span className="font-strong">{status.profile}</span>
					</Fact>
					<Fact label="Configuration">
						<span className="font-mono">{status.config_id}</span>
					</Fact>
					<Fact label="Used by">{retrieving ? 'A retrieval run' : 'Nothing right now'}</Fact>
				</Facts>
			) : profilesQuery.isError ? (
				<LoadFailed
					what="embedding profiles"
					error={profilesQuery.error}
					onRetry={() => profilesQuery.refetch()}
					retrying={profilesQuery.isFetching}
				/>
			) : (
				<div className="flex flex-wrap items-end gap-3">
					<FormField
						id="embedding-profile"
						label="Profile"
						className="w-full sm:w-80"
						help={
							profilesQuery.isSuccess && entries.length === 0 ? 'There is no embedding profile to serve.' : undefined
						}
					>
						{(props) => (
							<ChoiceSelect
								{...props}
								value={chosen}
								onChange={(name) =>
									setParams(
										(current) => {
											const next = new URLSearchParams(current);
											next.set(PARAM, name);
											return next;
										},
										{ replace: true }
									)
								}
								disabled={entries.length === 0}
								placeholder={profilesQuery.isLoading ? 'Loading profiles…' : 'Choose a profile'}
								options={entries.map((e) => [e.profile.name, `${e.profile.name} · ${e.profile.display_name}`] as const)}
							/>
						)}
					</FormField>
					{status && (
						<Badge variant="secondary" className="mb-2">
							<CircleDashedIcon aria-hidden data-icon="inline-start" />
							Not serving
						</Badge>
					)}
				</div>
			)}
			{status && (running || status.ended) && <Details status={status} />}
			<p className="text-foreground-muted text-dense max-w-[72ch]">
				Chats do not need this: they use the embedding model chosen in Admin, under Settings, Documents. Serve one here
				to compare it in a retrieval benchmark.
			</p>
		</Panel>
	);
}

function State({ ready }: { ready: boolean }) {
	return ready ? (
		<Badge variant="success">
			<ActivityIcon aria-hidden data-icon="inline-start" />
			Serving
		</Badge>
	) : (
		<Badge variant="secondary">
			<LoaderCircleIcon aria-hidden data-icon="inline-start" className="animate-spin" />
			Loading
		</Badge>
	);
}

/** Its log, open while it says something the state does not (loading, or why it ended), and its endpoint. */
function Details({ status }: { status: EmbedderStatus }) {
	// Unless it was opened or folded by hand.
	const [choice, setChoice] = useState<boolean | null>(null);
	return (
		<div className="flex flex-col">
			<Disclosure
				title="Embedding server log"
				description={status.running ? 'Its latest lines.' : 'Its last lines.'}
				level={3}
				open={choice ?? !status.ready}
				onOpenChange={setChoice}
			>
				<ServeLog lines={status.log.map((text, n) => ({ n, text }))} streaming={false} />
			</Disclosure>
			{status.running && (
				<Disclosure title="Embedding endpoint" description="Where it answers." level={3}>
					<CopyText text={`http://127.0.0.1:${status.port}/v1`} what="endpoint" />
				</Disclosure>
			)}
		</div>
	);
}
