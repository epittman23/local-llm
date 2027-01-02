import { Navigate, useLocation } from 'react-router';
import { SectionSkeleton } from '@/components/layout/SectionTabs';
import { PageHeader } from '@/components/ui/page-header';
import { routePaths } from '@/routes/routePaths';
import { ChatModelPanel } from './ChatModelPanel';
import { EmbeddingPanel } from './EmbeddingPanel';
import { LivePanel } from './LivePanel';
import { useBenchmarksGate } from './useBenchmarksGate';

/**
 * Serving on this machine as a page of its own (#1246): the chat model, its
 * live telemetry and the embedding model. A model stays served while tests
 * come and go, so it is not part of Benchmarks, though the same accounts see
 * both.
 */
export function ServerPage() {
	const gate = useBenchmarksGate();
	if (gate !== 'allowed') return <SectionSkeleton label="server" />;
	return (
		<div className="flex h-full flex-col">
			<div className="border-b px-4 pt-4 pb-3">
				<div className="ps-[var(--shell-menu-inset,0px)]">
					<PageHeader title="Server" description="Serve models on this machine and watch them while they work." />
				</div>
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<ChatModelPanel />
				<LivePanel />
				<EmbeddingPanel />
			</div>
		</div>
	);
}

/** Serve's and Live's old addresses, which bookmarks and old notes still hold, with whatever they filled in. */
export function ToServerPage() {
	const { search, hash } = useLocation();
	return <Navigate to={{ pathname: routePaths.server, search, hash }} replace />;
}
