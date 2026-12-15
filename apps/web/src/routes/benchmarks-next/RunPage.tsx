import { ActivityIcon, CircleDashedIcon, PlayIcon, SquareIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { OutcomeBadge } from '@/routes/benchmarks/OutcomeBadge';
import { JOB, LATEST, LOG_LINES, PROFILES, SERVED, TELEMETRY } from './fixtures';
import { useMockState, useNextHref } from './NextLayout';
import { Kpi, Panel, Progress } from './parts';

const BENCHMARKS = ['HumanEval+', 'MBPP+', 'DS-1000', 'MATH-500', 'LiveCodeBench'];

/**
 * Serve, Live and Tests on one page: the model being served, the job running
 * against it, and the machine's telemetry, top to bottom in that order.
 */
export function RunPage() {
	const [state] = useMockState();
	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col gap-1">
				<h2 className="text-heading font-title tracking-tight">Run</h2>
				<p className="text-foreground-muted">
					Serve a model, run tests against it, and watch the machine while it works.
				</p>
			</div>
			<ModelPanel />
			<JobPanel />
			{state !== 'idle' && <TelemetryPanel />}
		</div>
	);
}

function ModelPanel() {
	const [state, setState] = useMockState();
	const [profile, setProfile] = useState(SERVED.profile);

	if (state === 'idle') {
		return (
			<Panel
				id="model"
				title="Model"
				description="Pick a profile and serve it on port 8090. Tests and telemetry follow once it is up."
				action={
					<Button onClick={() => setState('serving')}>
						<PlayIcon aria-hidden data-icon="inline-start" />
						Serve model
					</Button>
				}
			>
				<div className="flex flex-wrap items-end gap-x-6 gap-y-4">
					<div className="flex flex-col gap-2">
						<Label htmlFor="run-profile">Profile</Label>
						<Select value={profile} onValueChange={setProfile}>
							<SelectTrigger id="run-profile" className="w-48">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{PROFILES.map((p) => (
									<SelectItem key={p} value={p}>
										{p}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<Badge variant="secondary" className="mb-2">
						<CircleDashedIcon aria-hidden data-icon="inline-start" />
						Not serving
					</Badge>
				</div>
			</Panel>
		);
	}

	// Once served, the model is context for the job: one quiet strip, not a panel.
	return (
		<section aria-label="Model" className="bg-surface-1 flex flex-col gap-2 rounded-panel border px-4 py-3">
			<div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
				<dl className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
					<Fact label="Model">
						<Badge variant="success">
							<ActivityIcon aria-hidden data-icon="inline-start" />
							Serving
						</Badge>
						<span className="font-strong ms-2">
							{SERVED.profile} v{SERVED.version}
						</span>
					</Fact>
					<Fact label="Configuration">
						<span className="font-mono">{SERVED.configId}</span>
					</Fact>
					<Fact label="Context">
						<span className="tabular-nums">{SERVED.context.toLocaleString('en')} tokens</span>
					</Fact>
					<Fact label="Up">
						<span>{SERVED.since.replace(' ago', '')}</span>
					</Fact>
				</dl>
				<Button variant="outline" onClick={() => setState('idle')}>
					<SquareIcon aria-hidden data-icon="inline-start" />
					Stop model
				</Button>
			</div>
			<details className="text-dense">
				<summary className="cursor-pointer font-strong">Flags and server log</summary>
				<p className="mt-2 font-mono">{SERVED.flags}</p>
				<pre className="bg-page mt-2 max-h-48 overflow-auto rounded-lg border p-3 font-mono whitespace-pre-wrap">
					{LOG_LINES.join('\n')}
				</pre>
			</details>
		</section>
	);
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex items-center gap-2">
			<dt className="text-foreground-muted text-dense">{label}</dt>
			<dd className="flex min-h-6 items-center">{children}</dd>
		</div>
	);
}

function JobPanel() {
	const [state, setState] = useMockState();
	const href = useNextHref();
	const [picked, setPicked] = useState<string[]>(JOB.benchmarks);

	if (state === 'idle') {
		return (
			<Panel id="job" title="Tests" description="Tests run against the model being served.">
				<p className="text-foreground-muted">Serve a model above to run tests against it.</p>
			</Panel>
		);
	}

	if (state === 'serving') {
		return (
			<Panel
				id="job"
				title="Tests"
				description={`Run a tier against ${SERVED.profile}. Answers may use the whole context window.`}
				action={
					<Button onClick={() => setState('testing')}>
						<PlayIcon aria-hidden data-icon="inline-start" />
						Start tests
					</Button>
				}
			>
				<div className="grid max-w-[40rem] gap-4 sm:grid-cols-2">
					<div className="flex flex-col gap-2">
						<Label htmlFor="run-tier">Tier</Label>
						<Select defaultValue="standard">
							<SelectTrigger id="run-tier" className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="smoke">smoke: 8 items per benchmark</SelectItem>
								<SelectItem value="standard">standard: 50 items per benchmark</SelectItem>
								<SelectItem value="full">full: every item</SelectItem>
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor="run-limit">Time limit per item, minutes</Label>
						<Input id="run-limit" type="number" min={1} max={240} defaultValue={15} className="w-full" />
					</div>
					<fieldset className="flex flex-col gap-2 sm:col-span-2">
						<legend className="font-strong mb-2">Benchmarks</legend>
						<div className="flex flex-wrap gap-x-6 gap-y-3">
							{BENCHMARKS.map((b) => (
								<div key={b} className="flex items-center gap-2">
									<Checkbox
										id={`run-b-${b}`}
										checked={picked.includes(b)}
										onCheckedChange={(on) => setPicked(on ? [...picked, b] : picked.filter((x) => x !== b))}
									/>
									<Label htmlFor={`run-b-${b}`}>{b}</Label>
								</div>
							))}
						</div>
					</fieldset>
				</div>
			</Panel>
		);
	}

	return (
		<Panel
			id="job"
			title={`Tests on ${JOB.tier}`}
			description={`${JOB.benchmarks.join(', ')} against ${SERVED.profile}, ${JOB.limitMinutes} min per item. Running ${JOB.elapsed}, ${JOB.left} left.`}
			action={
				<Button variant="outline" onClick={() => setState('serving')}>
					<SquareIcon aria-hidden data-icon="inline-start" />
					Stop tests
				</Button>
			}
		>
			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
				<div className="flex flex-col gap-4">
					<Progress done={JOB.graded} total={JOB.total} label="Tests progress" />
					<div>
						<h3 className="text-foreground-muted text-dense mb-2">Graded so far</h3>
						<ul className="flex flex-col gap-2">
							{JOB.counts.map((c) => (
								<li key={c.outcome} className="flex items-center justify-between gap-4">
									<OutcomeBadge outcome={c.outcome} />
									<span className="tabular-nums">{c.n}</span>
								</li>
							))}
						</ul>
					</div>
					<p className="text-dense">
						<span className="text-foreground-muted">Now answering </span>
						<span className="font-mono">{JOB.current.item}</span>
						<span className="text-foreground-muted">, for {JOB.current.for}</span>
					</p>
				</div>
				<div className="flex min-w-0 flex-col gap-2">
					<div className="flex items-baseline justify-between gap-2">
						<h3 className="font-strong">Latest answers</h3>
						<Link
							to={href('/results', { tier: 'standard', benchmark: 'HumanEval+', open: 'c98ef02c' })}
							className="text-brand text-dense underline-offset-4 hover:underline"
						>
							All answers in Results
						</Link>
					</div>
					<Table aria-label="Latest answers">
						<TableHeader>
							<TableRow>
								<TableHead scope="col">Item</TableHead>
								<TableHead scope="col">Outcome</TableHead>
								<TableHead scope="col" className="text-right">
									Time, s
								</TableHead>
								<TableHead scope="col" className="text-right">
									Tokens
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{LATEST.map((a) => (
								<TableRow key={a.item}>
									<TableCell>
										<Link
											to={href('/results', {
												tier: 'standard',
												benchmark: a.benchmark,
												open: 'c98ef02c',
												item: a.item
											})}
											className="text-brand font-mono underline-offset-4 hover:underline"
										>
											{a.item}
										</Link>
										<span className="text-foreground-muted text-caption block">{a.when}</span>
									</TableCell>
									<TableCell>
										<OutcomeBadge outcome={a.outcome} />
									</TableCell>
									<TableCell className="text-right tabular-nums">{a.seconds.toLocaleString('en')}</TableCell>
									<TableCell className="text-right tabular-nums">{a.tokens.toLocaleString('en')}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			</div>
		</Panel>
	);
}

function TelemetryPanel() {
	return (
		<Panel
			id="telemetry"
			title="Machine"
			description="Recorded every 2 s while the model is served. Every sample is also in a table below the tiles, as on Live today."
		>
			<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
				{TELEMETRY.map((t) => (
					<Kpi key={t.title} {...t} />
				))}
			</div>
		</Panel>
	);
}
