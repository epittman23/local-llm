import { useState } from 'react';
import { toast } from 'sonner';
import { WorkspaceRequestError } from '@/lib/apis/sandbox';
import { parseWorkspaceListing, VIEW_MAX_BYTES } from '@/lib/chat/workspaceTree';
import { FilesList } from '@/routes/chat/FilesList';
import type { FolderState } from '@/routes/chat/useWorkspaceFiles';
import { Panel } from './parts';

/** An invented workspace, as the Files section lists it: a folder of data, a script, a page, a file too large to view, a link. */
const listed = (body: unknown, path: string): FolderState => ({
	status: 'done',
	listing: parseWorkspaceListing(body, path),
	refreshing: false,
	error: null
});
export const SAMPLE_FOLDERS: Record<string, FolderState> = {
	'': listed(
		{
			path: '/workspace',
			entries: [
				{ name: 'data', kind: 'dir', size: 4096, mtime: 0 },
				{ name: 'outputs', kind: 'dir', size: 4096, mtime: 0 },
				{ name: 'fit_regression_with_robust_standard_errors.py', kind: 'file', size: 6_421, mtime: 0 },
				{ name: 'report.html', kind: 'file', size: 48_211, mtime: 0 },
				{ name: 'survey_raw.parquet', kind: 'file', size: VIEW_MAX_BYTES * 3, mtime: 0 },
				{ name: 'latest', kind: 'link', size: 0, mtime: 0 }
			],
			truncated: false
		},
		''
	),
	'/workspace/data': listed(
		{
			path: '/workspace/data',
			entries: [
				{ name: 'survey.csv', kind: 'file', size: 182_004, mtime: 0 },
				{ name: 'codebook.md', kind: 'file', size: 3_120, mtime: 0 }
			],
			truncated: true
		},
		'/workspace/data'
	),
	'/workspace/outputs': { status: 'loading' }
};

const noop = () => {};
const quiet = async () => {};

/** The Files section with a folder open: its rows open, download and expand here, as they do in a chat. */
function FilesTreeDemo() {
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(['/workspace/data']));
	return (
		<Panel className="max-w-sm p-3">
			<FilesList
				folders={SAMPLE_FOLDERS}
				expanded={expanded}
				refreshing={false}
				onToggle={(path) =>
					setExpanded((prev) => {
						const next = new Set(prev);
						if (!next.delete(path)) next.add(path);
						return next;
					})
				}
				onRetry={noop}
				onRefresh={() => toast.success('Refreshed the files')}
				onOpen={(entry) => toast.success(`Opened ${entry.name} in the canvas`)}
				onDownload={async (path, kind) => {
					await new Promise((resolve) => setTimeout(resolve, 600));
					toast.success(kind === 'zip' ? `Downloaded ${path || 'the sandbox'} as a zip` : `Downloaded ${path}`);
				}}
			/>
		</Panel>
	);
}

/** One state of the Files section, in a panel of its width. */
function FilesState({ root }: { root: FolderState }) {
	return (
		<Panel className="max-w-sm p-3">
			<FilesList
				folders={{ '': root }}
				expanded={new Set()}
				refreshing={false}
				onToggle={noop}
				onRetry={() => toast.success('Trying again')}
				onRefresh={noop}
				onOpen={noop}
				onDownload={quiet}
			/>
		</Panel>
	);
}

export function FilesTabDemo() {
	return (
		<div className="flex flex-col gap-4">
			<FilesTreeDemo />
			<div className="grid gap-4 md:grid-cols-2">
				<FilesState root={{ status: 'loading' }} />
				<FilesState root={listed({ path: '/workspace', entries: [] }, '')} />
				<FilesState
					root={{
						status: 'failed',
						error: new WorkspaceRequestError(409, 'The agent is using the sandbox. Try again in a moment.'),
						retrying: false
					}}
				/>
				<FilesState root={{ status: 'failed', error: new WorkspaceRequestError(503, 'No sandbox'), retrying: false }} />
			</div>
		</div>
	);
}
