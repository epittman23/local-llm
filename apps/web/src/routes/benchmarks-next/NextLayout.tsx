import { Outlet, useLocation, useSearchParams } from 'react-router';
import { SectionSkeleton, SectionTabs } from '@/components/layout/SectionTabs';
import { Label } from '@/components/ui/label';
import { PageHeader } from '@/components/ui/page-header';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { StatusNotice } from '@/components/ui/status-notice';
import { StatusChip } from '@/routes/benchmarks/BenchmarksLayout';
import { useBenchmarksGate } from '@/routes/benchmarks/useBenchmarksGate';
import { MOCK_STATES, MOVES, type MockState, SERVED } from './fixtures';

export const NEXT = '/benchmarks-next';

/** The mockup's state, kept in the address so a reaction can link the exact view (NAV-1). */
export function useMockState(): [MockState, (next: MockState) => void] {
	const [params, setParams] = useSearchParams();
	const raw = params.get('state');
	const state: MockState = raw === 'idle' || raw === 'serving' ? raw : 'testing';
	const set = (next: MockState) =>
		setParams(
			(prev) => {
				const p = new URLSearchParams(prev);
				p.set('state', next);
				return p;
			},
			{ replace: true }
		);
	return [state, set];
}

/** A link inside the mockup that keeps its state. */
export function useNextHref() {
	const [state] = useMockState();
	return (path: string, extra?: Record<string, string>) => {
		const p = new URLSearchParams({ state, ...extra });
		return `${NEXT}${path}?${p}`;
	};
}

/**
 * Phase 3 of docs/plans/benchmarks-rework.md: the Benchmarks section as four
 * pages instead of eight, filled with invented data. Throwaway: it never
 * merges, and Phases 4-7 build what the owner approves.
 */
export function NextLayout() {
	const gate = useBenchmarksGate();
	const { pathname } = useLocation();
	const href = useNextHref();
	const [state] = useMockState();

	if (gate !== 'allowed') return <SectionSkeleton label="benchmarks" />;

	const tab = (path: string, label: string, group: string) => ({
		to: href(path),
		label,
		group,
		active: path === '' ? pathname === NEXT || pathname === `${NEXT}/` : pathname.startsWith(`${NEXT}${path}`)
	});
	const tabs = [
		tab('', 'Overview', 'Now'),
		tab('/run', 'Run', 'Do'),
		tab('/tune', 'Tune', 'Do'),
		tab('/results', 'Results', 'Read')
	];
	const chip =
		state === 'testing'
			? { label: 'Tests running', detail: '38 of 120', to: href('/run') }
			: state === 'serving'
				? { label: `Serving ${SERVED.profile}`, detail: SERVED.configId, to: href('/run') }
				: null;

	return (
		<div className="flex h-full flex-col">
			<div className="flex flex-col gap-3 border-b px-4 pt-4">
				<div className="ps-[var(--shell-menu-inset,0px)]">
					<PageHeader title="Benchmarks" description="Serve a local model, measure it, and compare configurations." />
				</div>
				<div className="flex flex-wrap-reverse items-center justify-end gap-x-4 gap-y-1">
					<SectionTabs label="Benchmarks" tabs={tabs} className="min-w-0 flex-[1_1_28rem]" />
					<StatusChip state={chip} />
				</div>
			</div>
			<div className="flex-1 overflow-y-auto p-4">
				<div className="flex flex-col gap-6">
					<MockNotice />
					<Outlet />
				</div>
			</div>
		</div>
	);
}

/** Says, on every page, that nothing here was measured, and lets the reviewer switch what is running. */
function MockNotice() {
	const [state, setState] = useMockState();
	return (
		<StatusNotice tone="warning" title="A mockup with invented data">
			<div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between lg:gap-6">
				<p className="text-dense max-w-[72ch]">
					Nothing here was measured, and no button starts or stops anything. {MOVES}
				</p>
				<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2">
					<Label id="mock-state-label">Show it with</Label>
					<SegmentedControl
						aria-labelledby="mock-state-label"
						value={state}
						onValueChange={setState}
						options={MOCK_STATES}
					/>
				</div>
			</div>
		</StatusNotice>
	);
}
