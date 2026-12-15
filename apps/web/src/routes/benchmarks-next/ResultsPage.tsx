import { ChevronDownIcon, ChevronUpIcon, DownloadIcon, FileTextIcon } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Markdown } from '@/components/chat/markdown/Markdown';
import { UserBubble } from '@/components/chat/UserBubble';
import { SidePanel } from '@/components/layout/SidePanel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RowButton } from '@/components/ui/row-button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { OutcomeBadge } from '@/routes/benchmarks/OutcomeBadge';
import { ANSWERS, AUDIT, CONFIGS, ciText, FAILURE, PROMPT, pct, RESPONSE, THINKING } from './fixtures';
import { VerdictBadge } from './parts';

/**
 * Compare, Answers and Report as one page: configurations ranked for a tier
 * and benchmark; a row opens its answers beside the table; selected rows are
 * written up as a report.
 */
export function ResultsPage() {
	const [params, setParams] = useSearchParams();
	const tier = params.get('tier') ?? 'standard';
	const benchmark = params.get('benchmark') ?? 'HumanEval+';
	const open = params.get('open');
	const selected = (params.get('sel') ?? '').split(',').filter(Boolean);
	const reporting = params.get('report') === '1';
	const set = (patch: Record<string, string | null>) =>
		setParams(
			(prev) => {
				const p = new URLSearchParams(prev);
				for (const [k, v] of Object.entries(patch)) {
					if (v === null) p.delete(k);
					else p.set(k, v);
				}
				return p;
			},
			{ replace: true }
		);
	const toggle = (id: string, on: boolean) =>
		set({ sel: (on ? [...selected, id] : selected.filter((s) => s !== id)).join(',') || null });
	const openConfig = CONFIGS.find((c) => c.id === open) ?? null;

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-end justify-between gap-4">
				<div className="flex flex-col gap-1">
					<h2 className="text-heading font-title tracking-tight">Results</h2>
					<p className="text-foreground-muted">
						Configurations ranked by pass rate. Open one to read its answers; select two or more to write a report.
					</p>
				</div>
				<div className="flex flex-col items-end gap-1">
					<Button disabled={selected.length < 2} onClick={() => set({ report: '1' })}>
						<FileTextIcon aria-hidden data-icon="inline-start" />
						{selected.length < 2 ? 'Write report' : `Write report on ${selected.length}`}
					</Button>
					{selected.length < 2 && (
						<p className="text-foreground-muted text-caption">Select two or more configurations first.</p>
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-end gap-4">
				<div className="flex flex-col gap-2">
					<Label htmlFor="results-tier">Tier</Label>
					<Select value={tier} onValueChange={(v) => set({ tier: v })}>
						<SelectTrigger id="results-tier" className="w-40">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{['smoke', 'standard', 'full'].map((t) => (
								<SelectItem key={t} value={t}>
									{t}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<div className="flex flex-col gap-2">
					<Label htmlFor="results-benchmark">Benchmark</Label>
					<Select value={benchmark} onValueChange={(v) => set({ benchmark: v })}>
						<SelectTrigger id="results-benchmark" className="w-48">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{['HumanEval+', 'MBPP+', 'DS-1000', 'MATH-500', 'LiveCodeBench'].map((b) => (
								<SelectItem key={b} value={b}>
									{b}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<p className="text-foreground-muted text-dense pb-2">
					Full context window, 15 min per item. Runs with another budget are listed under their own budget.
				</p>
			</div>

			<div className="flex h-[46rem] max-h-[85dvh] min-h-[28rem] overflow-hidden rounded-panel border">
				<div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
					<Table aria-label={`Configurations on ${tier} ${benchmark}`} stickyHeader stickyFirstColumn>
						<TableHeader>
							<TableRow>
								<TableHead scope="col">Configuration</TableHead>
								<TableHead scope="col" className="text-right">
									Pass rate, %
								</TableHead>
								<TableHead scope="col" className="text-right">
									Passes per minute
								</TableHead>
								<TableHead scope="col" className="text-right">
									Failures
								</TableHead>
								<TableHead scope="col">Against the leader</TableHead>
								<TableHead scope="col">Last run</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{CONFIGS.map((c, i) => (
								<TableRow
									key={c.id}
									data-state={c.id === open ? 'selected' : undefined}
									onOpen={() => set({ open: c.id, item: null })}
								>
									<TableCell>
										<div className="flex items-start gap-3">
											<Checkbox
												aria-label={`Select ${c.label} (${c.id}) for the report`}
												checked={selected.includes(c.id)}
												onCheckedChange={(on) => toggle(c.id, on === true)}
												className="mt-0.5"
											/>
											<div className="flex min-w-0 flex-col">
												<Button
													variant="link"
													onClick={() => set({ open: c.id, item: null })}
													className="h-auto justify-start p-0 font-strong"
												>
													{c.label}
												</Button>
												<span className="text-foreground-muted text-dense">
													<span className="font-mono">{c.id}</span> · {c.differs}
												</span>
											</div>
										</div>
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{pct(c.rate)}
										<span className="text-foreground-muted text-dense block">{ciText(c.ci)}</span>
									</TableCell>
									<TableCell className="text-right tabular-nums">{c.ppm.toFixed(2)}</TableCell>
									<TableCell className="text-right tabular-nums">
										{c.failures} of {c.items}
									</TableCell>
									<TableCell>
										{i === 0 ? (
											<span className="text-foreground-muted text-dense">the leader</span>
										) : (
											<VerdictBadge verdict={c.rate >= 0.74 ? 'not different' : 'worse'} />
										)}
									</TableCell>
									<TableCell className="text-dense">{c.lastRun}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
					<p className="text-foreground-muted text-dense">
						Two rows of qwen36 differ only in the power caps: capped and uncapped runs never share a configuration.
					</p>
				</div>
				<SidePanel
					open={!!openConfig}
					onClose={() => set({ open: null, item: null })}
					title="Answers"
					heading={openConfig ? `Answers: ${openConfig.label}` : 'Answers'}
					storageKey="benchmarksNext.answers"
					defaultWidth={(space) => Math.round(space * 0.5)}
					minWidth={360}
				>
					{openConfig && <AnswersPane />}
				</SidePanel>
			</div>

			<ReportDialog
				open={reporting}
				onClose={() => set({ report: null })}
				configs={CONFIGS.filter((c) => selected.includes(c.id))}
				what={`${tier} ${benchmark}`}
			/>
		</div>
	);
}

function AnswersPane() {
	const [params, setParams] = useSearchParams();
	const item = params.get('item') ?? ANSWERS[0].item;
	const answer = ANSWERS.find((a) => a.item === item) ?? ANSWERS[0];
	const [allThinking, setAllThinking] = useState(false);
	const choose = (id: string) =>
		setParams(
			(prev) => {
				const p = new URLSearchParams(prev);
				p.set('item', id);
				return p;
			},
			{ replace: true }
		);

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
			<nav aria-label="Items, failures first" className="max-h-48 shrink-0 overflow-y-auto border-b p-2">
				<p className="text-foreground-muted text-dense px-2 pb-1">
					{ANSWERS.filter((a) => a.outcome !== 'pass').length} failures, then passes
				</p>
				<ul className="flex flex-col">
					{ANSWERS.map((a) => (
						<li key={a.item}>
							<RowButton
								aria-current={a.item === answer.item ? 'true' : undefined}
								onClick={() => choose(a.item)}
								className="flex items-center justify-between gap-2 px-2 py-1.5"
							>
								<span className="font-mono text-dense">{a.item}</span>
								<OutcomeBadge outcome={a.outcome} />
							</RowButton>
						</li>
					))}
				</ul>
			</nav>
			<article aria-label={answer.item} className="flex flex-col gap-4 p-4">
				<div className="flex flex-wrap items-center gap-2">
					<h3 className="text-title font-title font-mono tracking-tight">{answer.item}</h3>
					<OutcomeBadge outcome={answer.outcome} />
				</div>
				<p className="text-foreground-muted text-dense tabular-nums">
					{answer.tokens.toLocaleString('en')} tokens in {answer.seconds.toLocaleString('en')} s
				</p>
				<section aria-label="Prompt" className="flex flex-col items-end gap-1">
					<UserBubble>
						<Markdown id={`mock-prompt-${answer.item}`} content={PROMPT} />
					</UserBubble>
				</section>
				<section aria-labelledby="mock-thinking" className="flex flex-col gap-2">
					<div className="flex items-center justify-between gap-2">
						<h4 id="mock-thinking" className="text-foreground-muted text-dense font-strong">
							Thinking
						</h4>
						<Button
							variant="ghost"
							size="sm"
							aria-expanded={allThinking}
							aria-controls="mock-thinking-text"
							onClick={() => setAllThinking(!allThinking)}
						>
							{allThinking ? (
								<ChevronUpIcon aria-hidden data-icon="inline-start" />
							) : (
								<ChevronDownIcon aria-hidden data-icon="inline-start" />
							)}
							{allThinking ? 'Show less' : 'Show all'}
						</Button>
					</div>
					<pre
						id="mock-thinking-text"
						className={`bg-page text-foreground-muted overflow-hidden rounded-lg border p-3 font-mono text-dense whitespace-pre-wrap ${allThinking ? '' : 'max-h-[6lh]'}`}
					>
						{THINKING}
					</pre>
				</section>
				<section aria-label="Answer">
					<Markdown id={`mock-answer-${answer.item}`} content={RESPONSE} />
				</section>
				{answer.outcome !== 'pass' && (
					<section aria-labelledby="mock-failure" className="flex flex-col gap-2">
						<h4 id="mock-failure" className="text-danger text-dense font-strong">
							Why it failed
						</h4>
						<pre className="bg-page rounded-lg border p-3 font-mono text-dense whitespace-pre-wrap">{FAILURE}</pre>
					</section>
				)}
			</article>
		</div>
	);
}

function ReportDialog({
	open,
	onClose,
	configs,
	what
}: {
	open: boolean;
	onClose: () => void;
	configs: typeof CONFIGS;
	what: string;
}) {
	const [a, b] = configs;
	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Write report</DialogTitle>
					<DialogDescription>
						{configs.length} configurations on {what}. The design is checked first, then each pair is compared.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">
					<Table aria-label="Design checks">
						<TableHeader>
							<TableRow>
								<TableHead scope="col">Check</TableHead>
								<TableHead scope="col">Result</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{AUDIT.map((r) => (
								<TableRow key={r.check}>
									<TableCell className="font-strong">{r.check}</TableCell>
									<TableCell>{r.result}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
					{a && b && (
						<p className="max-w-[72ch]">
							<span className="font-strong">{a.label}</span> against <span className="font-strong">{b.label}</span>:
							pass rates {pct(a.rate)} and {pct(b.rate)}, a difference of {((a.rate - b.rate) * 100).toFixed(1)} points
							(95% interval −9.8 to 17.8). <VerdictBadge verdict="not different" /> With 50 items each, a difference
							under about 15 points cannot be told apart.
						</p>
					)}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button onClick={onClose}>
						<DownloadIcon aria-hidden data-icon="inline-start" />
						Download report
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
