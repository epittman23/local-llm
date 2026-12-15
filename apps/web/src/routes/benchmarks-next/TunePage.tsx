import { CheckCircle2Icon, CircleDashedIcon, CircleXIcon, PlayIcon } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RowButton } from '@/components/ui/row-button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { CANDIDATES, ciText, pct, ROUNDS, SEARCHES } from './fixtures';
import { Panel, VerdictBadge } from './parts';

type Stage = 'prescreen' | 'tune';

/**
 * Pre-screen and Tune as two stages of one search: a cheap llama-bench sweep
 * narrows the flags, and its leaders go on to be served and scored.
 */
export function TunePage() {
	const [params, setParams] = useSearchParams();
	const stage: Stage = params.get('stage') === 'tune' ? 'tune' : 'prescreen';
	const go = (next: Stage) =>
		setParams((prev) => {
			const p = new URLSearchParams(prev);
			p.set('stage', next);
			return p;
		});
	const leaders = CANDIDATES.filter((c) => c.leader);

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col gap-1">
				<h2 className="text-heading font-title tracking-tight">Tune</h2>
				<p className="text-foreground-muted">
					Search a profile's flags in two stages: measure raw speed cheaply, then score the fastest that fit.
				</p>
			</div>

			<div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
				<div className="flex min-w-0 flex-col gap-6">
					<Panel
						id="search"
						title="qwen4, started 2026-12-08"
						description="Searching n-cpu-moe 36-44, ubatch and batch, at 65,536 tokens of context."
					>
						<ol aria-label="Stages" className="grid gap-2 sm:grid-cols-2">
							<StageStep
								n={1}
								title="Pre-screen"
								detail="llama-bench, 40 points. Raw tokens/s; never compared with served runs."
								state="done"
								current={stage === 'prescreen'}
								onOpen={() => go('prescreen')}
							/>
							<StageStep
								n={2}
								title="Tune"
								detail="Serve each leader and score it on the standard tier."
								state="running"
								current={stage === 'tune'}
								onOpen={() => go('tune')}
							/>
						</ol>
					</Panel>

					{stage === 'prescreen' ? (
						<Panel
							id="candidates"
							title="Pre-screen candidates"
							description="Fastest first. A leader is a candidate that also loads at the profile's full context."
							action={
								<Button onClick={() => go('tune')}>
									<PlayIcon aria-hidden data-icon="inline-start" />
									Tune {leaders.length} leaders
								</Button>
							}
						>
							<Table aria-label="Pre-screen candidates" stickyFirstColumn>
								<TableHeader>
									<TableRow>
										<TableHead scope="col">Candidate</TableHead>
										<TableHead scope="col">Flags</TableHead>
										<TableHead scope="col" className="text-right">
											Generation, tokens/s
										</TableHead>
										<TableHead scope="col" className="text-right">
											Prompt, tokens/s
										</TableHead>
										<TableHead scope="col">Loads at 65,536</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{CANDIDATES.map((c) => (
										<TableRow key={c.id}>
											<TableCell>
												<span className="flex items-center gap-2">
													<span className="font-mono">{c.id}</span>
													{c.leader && <Badge variant="secondary">leader</Badge>}
												</span>
											</TableCell>
											<TableCell className="font-mono text-dense">{c.flags}</TableCell>
											<TableCell className="text-right tabular-nums">{c.gen.toFixed(1)}</TableCell>
											<TableCell className="text-right tabular-nums">{c.prompt.toFixed(1)}</TableCell>
											<TableCell>
												{c.loads === null ? (
													<Badge variant="secondary">not checked</Badge>
												) : c.loads ? (
													<Badge variant="success">
														<CheckCircle2Icon aria-hidden data-icon="inline-start" />
														loads
													</Badge>
												) : (
													<Badge variant="danger">
														<CircleXIcon aria-hidden data-icon="inline-start" />
														out of memory
													</Badge>
												)}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</Panel>
					) : (
						<Panel
							id="rounds"
							title="Tune rounds"
							description="Each leader served and scored on standard HumanEval+, against the profile. Pass rates are percentages with their 95% interval."
							action={<Button variant="outline">Adopt p-04 as qwen4 v4</Button>}
						>
							<Table aria-label="Tune rounds" stickyFirstColumn>
								<TableHeader>
									<TableRow>
										<TableHead scope="col">Configuration</TableHead>
										<TableHead scope="col" className="text-right">
											Round
										</TableHead>
										<TableHead scope="col" className="text-right">
											Pass rate, %
										</TableHead>
										<TableHead scope="col" className="text-right">
											Passes per minute
										</TableHead>
										<TableHead scope="col">Against the profile</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{ROUNDS.map((r) => (
										<TableRow key={r.configId}>
											<TableCell>
												{r.config}
												<span className="text-foreground-muted text-dense block font-mono">{r.configId}</span>
											</TableCell>
											<TableCell className="text-right tabular-nums">{r.round}</TableCell>
											<TableCell className="text-right tabular-nums">
												{pct(r.rate)}
												<span className="text-foreground-muted text-dense block">{ciText(r.ci)}</span>
											</TableCell>
											<TableCell className="text-right tabular-nums">{r.ppm.toFixed(2)}</TableCell>
											<TableCell>
												{r.round === 0 ? (
													<span className="text-foreground-muted text-dense">the baseline</span>
												) : (
													<VerdictBadge verdict={r.verdict} />
												)}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
							<p className="text-foreground-muted text-dense">
								Round 3 of 3 starts when round 2 finishes: about 4 h. p-04 is better on passes per minute only; its pass
								rate is the profile's.
							</p>
						</Panel>
					)}
				</div>

				<Panel id="history" title="Searches" description="Past and running searches.">
					<ul className="-mx-2 flex flex-col">
						{SEARCHES.map((s, i) => (
							<li key={s.id}>
								<div
									aria-current={i === 0 ? 'true' : undefined}
									className="aria-[current=true]:bg-surface-3 flex flex-col gap-0.5 rounded-lg px-2 py-2"
								>
									<span className="font-strong">{s.id}</span>
									<span className="text-foreground-muted text-dense">
										{s.stage} · {s.state}
									</span>
								</div>
							</li>
						))}
					</ul>
				</Panel>
			</div>
		</div>
	);
}

function StageStep({
	n,
	title,
	detail,
	state,
	current,
	onOpen
}: {
	n: number;
	title: string;
	detail: string;
	state: 'done' | 'running';
	current: boolean;
	onOpen: () => void;
}) {
	return (
		<li>
			<RowButton
				aria-current={current ? 'step' : undefined}
				onClick={onOpen}
				className={cn('flex h-full flex-col items-start gap-1 border p-3', current && 'border-brand')}
			>
				<span className="flex w-full items-center justify-between gap-2">
					<span className="font-strong">
						{n}. {title}
					</span>
					{state === 'done' ? (
						<Badge variant="success">
							<CheckCircle2Icon aria-hidden data-icon="inline-start" />
							done
						</Badge>
					) : (
						<Badge variant="secondary">
							<CircleDashedIcon aria-hidden data-icon="inline-start" />
							round 2 of 3
						</Badge>
					)}
				</span>
				<span className="text-foreground-muted text-dense">{detail}</span>
			</RowButton>
		</li>
	);
}
