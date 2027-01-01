import { ErrorDetails } from '@/components/common/failureToast';
import type { ServeJob, SwitchPreview } from '@/lib/apis/benchmarks';

const JOB_WORDS: Record<ServeJob, (current: string | null) => string> = {
	tests: (current) => `The Tests run${current ? ` on ${current}` : ''} will stop.`,
	tune: () => 'The Tune sweep will stop; it can be resumed from the Tune page.',
	prescreen: () => 'The pre-screen will stop.',
	retrieval: () => 'The retrieval run will stop; the setups it has finished are kept.'
};

/**
 * What serving another profile stops, or why it cannot happen (#1240): said
 * before the person confirms, by the chat's model picker and by Serve.
 */
export function SwitchEffects({ preview }: { preview: SwitchPreview }) {
	const { current, jobs, blocked } = preview;
	if (blocked) {
		return (
			<div>
				<p>
					It can't be served from here: something this app did not start is using the local server, such as a model left
					running by an earlier start of the app. Stop it in a terminal (pkill -f llama-server), then try again.
				</p>
				<ErrorDetails detail={blocked} />
			</div>
		);
	}
	return (
		<>
			<p>
				{current ? `Serving it stops ${current.model}, and any reply it is writing.` : 'Nothing is being served now.'}
			</p>
			{jobs.map((job) => (
				<p key={job} className="text-warning">
					{JOB_WORDS[job](current?.model ?? null)}
				</p>
			))}
		</>
	);
}
