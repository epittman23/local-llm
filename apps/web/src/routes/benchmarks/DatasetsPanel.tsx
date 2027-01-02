import { useState } from 'react';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Disclosure } from '@/components/settings/formFields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { DatasetStatus, WindowIncrement } from '@/lib/apis/benchmarks';
import { benchmarkName } from './compareFormat';
import { JobNotes, JobProgress, StopJob } from './JobProgress';
import { calibrationText, fetchLabel, incrementLabel } from './testsFormat';
import type { TestsJob } from './useTestsJob';

/** "5 of 7 ready. LiveCodeBench is not fetched." */
const summary = (datasets: DatasetStatus[]): string => {
	if (!datasets.length) return 'What the tests are drawn from.';
	const missing = datasets.filter((d) => !d.fetched);
	const ready = `${datasets.length - missing.length} of ${datasets.length} ready.`;
	if (!missing.length) return ready;
	return `${ready} ${missing.map((d) => d.name).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not fetched.`;
};

/**
 * What the items come from: set up once and then rarely touched, so it is
 * folded at the foot of the page. It is open when the last job was its own, so
 * what a check or a fetch found does not fold away as it ends.
 */
export function DatasetsPanel({
	datasets,
	windowed,
	job,
	held
}: {
	datasets: DatasetStatus[];
	windowed: Record<string, { increments: WindowIncrement[] }>;
	job: TestsJob;
	/** Another page's job is using the machine. */
	held: boolean;
}) {
	const [openByHand, setOpenByHand] = useState<boolean | null>(null);
	const [chosen, setChosen] = useState<string[]>([]);
	const [confirmRefetch, setConfirmRefetch] = useState(false);
	const own = job.log.job === 'fetch' || job.log.job === 'selfcheck';
	const refused = job.refused?.job === 'fetch' || job.refused?.job === 'selfcheck' ? job.refused : null;
	const open = openByHand ?? own;
	const off = job.busy || held;
	const increments = Object.values(windowed).flatMap((w) => w.increments);

	const items = (d: DatasetStatus) => (d.fetched ? (d.n_items ?? '–') : <Badge variant="secondary">Not fetched</Badge>);
	const name = (d: DatasetStatus) => (
		<span className="flex flex-wrap items-center gap-2">
			{d.name}
			{d.vendored && <Badge variant="secondary">In the repository</Badge>}
		</span>
	);
	const check = (d: DatasetStatus) =>
		d.calibration_stale ? (
			<span className="flex flex-wrap items-center gap-2">
				<span className="text-warning">{d.calibration_stale}</span>
				{d.fetched && (
					<Button size="xs" variant="outline" disabled={off} onClick={() => job.start({ job: 'selfcheck' })}>
						Check now
					</Button>
				)}
			</span>
		) : (
			calibrationText(d)
		);

	return (
		<section aria-label="Datasets" className="bg-surface-1 rounded-panel border px-4 py-2">
			<Disclosure title="Datasets" description={summary(datasets)} open={open} onOpenChange={setOpenByHand}>
				<div className="flex flex-col gap-4">
					<div className="flex flex-wrap items-center gap-2">
						<Button
							size="sm"
							variant="outline"
							disabled={off}
							onClick={() => job.start({ job: 'fetch', form: chosen.length ? { increments: chosen } : {} })}
						>
							{fetchLabel(increments, chosen)}
						</Button>
						<Button size="sm" variant="outline" disabled={off} onClick={() => setConfirmRefetch(true)}>
							Refetch datasets
						</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={off || !datasets.some((d) => d.fetched)}
							onClick={() => job.start({ job: 'selfcheck' })}
						>
							Check reference solutions
						</Button>
						{own && job.busy && <StopJob job={job} label="Stop" />}
						{off && !(own && job.busy) && (
							<p className="text-foreground-muted text-dense">Off while another job runs.</p>
						)}
					</div>
					{refused && (
						<p role="alert" className="text-danger text-dense">
							{refused.job === 'fetch' ? "Couldn't fetch the datasets" : "Couldn't check the reference solutions"}:{' '}
							{refused.error}
						</p>
					)}
					{own && job.log.error && (
						<p role="alert" className="text-danger text-dense">
							{job.log.error}
						</p>
					)}
					{own && <JobNotes notes={job.log.notes} />}
					{job.log.job === 'selfcheck' && (job.busy || job.log.items.length > 0) && <JobProgress job={job} />}
					{/* DAT-6: a wide table on a wide screen; on a narrow one each dataset is a block of label and value pairs. */}
					<div className="hidden sm:block">
						<Table aria-label="Dataset status">
							<TableHeader>
								<TableRow>
									<TableHead scope="col">Benchmark</TableHead>
									<TableHead scope="col" className="text-right">
										Items
									</TableHead>
									<TableHead scope="col">Revision</TableHead>
									<TableHead scope="col">Reference check</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{datasets.map((d) => (
									<TableRow key={d.benchmark}>
										<TableCell>{name(d)}</TableCell>
										<TableCell className="text-right tabular-nums">{items(d)}</TableCell>
										<TableCell className="font-mono">{d.revision ?? '–'}</TableCell>
										<TableCell>{check(d)}</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
					<ul aria-label="Dataset status" className="flex flex-col divide-y sm:hidden">
						{datasets.map((d) => (
							<li key={d.benchmark} className="flex flex-col gap-1.5 py-2 first:pt-0 last:pb-0">
								{name(d)}
								<dl className="text-dense grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
									<dt className="text-foreground-muted">Items</dt>
									<dd className="tabular-nums">{items(d)}</dd>
									<dt className="text-foreground-muted">Revision</dt>
									<dd className="font-mono break-all">{d.revision ?? '–'}</dd>
									<dt className="text-foreground-muted">Reference check</dt>
									<dd>{check(d)}</dd>
								</dl>
							</li>
						))}
					</ul>
					{Object.entries(windowed).map(([benchmark, { increments: files }]) => (
						<fieldset key={benchmark} className="text-dense flex flex-col">
							<legend className="text-foreground-muted mb-1">
								{benchmarkName(benchmark)} comes in files by release date. Fetching downloads the ones ticked.
							</legend>
							{files.map((inc) => (
								// LAY-3: rows 32 px apart (44 on touch), so one box's hit area never reaches the next.
								<div key={inc.name} className="flex min-h-8 w-fit items-center gap-2 pointer-coarse:min-h-11">
									<Checkbox
										id={`tests-increment-${benchmark}-${inc.name}`}
										checked={chosen.includes(inc.name)}
										onCheckedChange={(checked) =>
											setChosen((prev) => (checked === true ? [...prev, inc.name] : prev.filter((n) => n !== inc.name)))
										}
									/>
									<Label htmlFor={`tests-increment-${benchmark}-${inc.name}`} className="text-dense font-normal">
										{incrementLabel(inc)}
									</Label>
								</div>
							))}
						</fieldset>
					))}
				</div>
			</Disclosure>
			<ConfirmDialog
				open={confirmRefetch}
				onOpenChange={setConfirmRefetch}
				title="Refetch every dataset?"
				confirmLabel="Refetch datasets"
				destructive
				onConfirm={() => {
					setConfirmRefetch(false);
					job.start({ job: 'fetch', form: { force: true, ...(chosen.length ? { increments: chosen } : {}) } });
				}}
			>
				Each dataset is downloaded again and replaces the copy on disk. Datasets kept in the repository are only
				checked.
			</ConfirmDialog>
		</section>
	);
}
