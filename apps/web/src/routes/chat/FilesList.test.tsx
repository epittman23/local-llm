import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ServerUnreachableError } from '@/lib/apis/errors';
import { WorkspaceRequestError } from '@/lib/apis/sandbox';
import { parseWorkspaceListing, VIEW_MAX_BYTES } from '@/lib/chat/workspaceTree';
import { FilesList } from './FilesList';
import type { FolderState } from './useWorkspaceFiles';

const done = (body: unknown, path: string, extra: Partial<Extract<FolderState, { status: 'done' }>> = {}) =>
	({
		status: 'done',
		listing: parseWorkspaceListing(body, path),
		refreshing: false,
		error: null,
		...extra
	}) as FolderState;

const ROOT = done(
	{
		path: '/workspace',
		entries: [
			{ name: 'data', kind: 'dir', size: 4096, mtime: 0 },
			{ name: 'fit.py', kind: 'file', size: 12_288, mtime: 0 },
			{ name: 'huge.csv', kind: 'file', size: VIEW_MAX_BYTES + 1, mtime: 0 },
			{ name: 'latest', kind: 'link', size: 0, mtime: 0 },
			{ name: 'a-very-long-file-name-that-does-not-fit-in-the-panel.txt', kind: 'file', size: 300, mtime: 0 }
		],
		truncated: true
	},
	''
);
const DATA = done(
	{ path: '/workspace/data', entries: [{ name: 'survey.csv', kind: 'file', size: 2048, mtime: 0 }] },
	'/workspace/data'
);

function show(props: Partial<Parameters<typeof FilesList>[0]> = {}) {
	const handlers = {
		onToggle: vi.fn(),
		onRetry: vi.fn(),
		onRefresh: vi.fn(),
		onOpen: vi.fn(),
		onFocused: vi.fn(),
		onDownload: vi.fn(async () => undefined)
	};
	render(
		<TooltipProvider>
			<FilesList folders={{ '': ROOT }} expanded={new Set()} refreshing={false} {...handlers} {...props} />
		</TooltipProvider>
	);
	return handlers;
}

afterEach(cleanup);

describe('FilesList', () => {
	it('says what it is doing while the first listing runs, which may start the sandbox', () => {
		show({ folders: { '': { status: 'loading' } } });
		expect(screen.getByTestId('files-loading')).toBeInTheDocument();
		expect(screen.getByRole('status')).toHaveTextContent(
			'Opening the workspace. A stopped workspace starts first, which can take a few seconds.'
		);
	});

	it('says an empty workspace is empty, with Refresh and no zip', () => {
		show({ folders: { '': done({ path: '/workspace', entries: [] }, '') } });
		expect(screen.getByText('The workspace is empty')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Refresh the files' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Download as zip' })).toBeNull();
	});

	it.each([
		[409, 'The agent is using the workspace', 'A reply is running a command in it. Try again in a moment.'],
		[503, "The sandbox couldn't open the workspace", 'may not be set up on this machine'],
		[404, "Couldn't load the workspace files", "This chat's workspace isn't available."]
	])('says a %i in words, with Try again', (status, title, text) => {
		const { onRetry } = show({
			folders: { '': { status: 'failed', error: new WorkspaceRequestError(status, 'server words'), retrying: false } }
		});
		const notice = screen.getByRole('status');
		expect(notice).toHaveTextContent(title);
		expect(notice).toHaveTextContent(text);
		expect(notice).toHaveAttribute('data-tone', status === 409 ? 'warning' : 'danger');
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(onRetry).toHaveBeenCalledWith('');
	});

	it('says any other failure as a failed load, and is busy while it tries again', () => {
		show({ folders: { '': { status: 'failed', error: new ServerUnreachableError(), retrying: true } } });
		expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the workspace files");
		expect(screen.getByRole('alert')).toHaveTextContent('The server did not answer.');
		expect(screen.getByRole('button', { name: 'Trying again…' })).toBeDisabled();
	});

	it('lists folders, files with their kind and size, links that cannot be opened, and that there is more', () => {
		show();
		const list = screen.getByRole('list', { name: 'Workspace files' });
		const rows = within(list).getAllByTestId('workspace-entry');
		expect(rows.map((r) => r.dataset.kind)).toEqual(['dir', 'file', 'file', 'file', 'link']);
		const folder = screen.getByRole('button', { name: 'data' });
		expect(folder).toHaveAttribute('aria-expanded', 'false');
		expect(screen.getByRole('button', { name: 'fit.py Python · 12 kB' })).toBeInTheDocument();
		expect(rows[4]).toHaveTextContent("Link · can't be opened here");
		expect(within(rows[4]).queryByRole('button')).toBeNull();
		expect(screen.getByTestId('workspace-more')).toHaveTextContent('More not shown.');
		// A long name is cut, and whole in its title (TYP-7).
		const long = screen.getByText('a-very-long-file-name-that-does-not-fit-in-the-panel.txt');
		expect(long).toHaveClass('truncate');
		expect(long).toHaveAttribute('title', 'a-very-long-file-name-that-does-not-fit-in-the-panel.txt');
	});

	it('opens a folder by its row, and shows it listed, loading or failed inside', () => {
		const { onToggle, onRetry } = show();
		fireEvent.click(screen.getByRole('button', { name: 'data' }));
		expect(onToggle).toHaveBeenCalledWith('/workspace/data');
		cleanup();
		show({ folders: { '': ROOT, '/workspace/data': DATA }, expanded: new Set(['/workspace/data']) });
		const folder = screen.getByRole('button', { name: 'data' });
		expect(folder).toHaveAttribute('aria-expanded', 'true');
		const inside = document.getElementById(folder.getAttribute('aria-controls') ?? '');
		expect(inside && within(inside).getByRole('button', { name: 'survey.csv CSV · 2.0 kB' })).toBeInTheDocument();
		cleanup();
		show({ folders: { '': ROOT, '/workspace/data': { status: 'loading' } }, expanded: new Set(['/workspace/data']) });
		expect(screen.getByTestId('folder-loading')).toHaveTextContent('Opening data…');
		cleanup();
		const again = show({
			folders: {
				'': ROOT,
				'/workspace/data': { status: 'failed', error: new WorkspaceRequestError(500, 'boom'), retrying: false }
			},
			expanded: new Set(['/workspace/data'])
		});
		expect(screen.getByRole('status')).toHaveTextContent("Couldn't open this folder");
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(again.onRetry).toHaveBeenCalledWith('/workspace/data');
		expect(onRetry).not.toHaveBeenCalled();
	});

	it('says a folder that has gone since it was listed is no longer there', () => {
		show({
			folders: {
				'': ROOT,
				'/workspace/data': {
					status: 'failed',
					error: new WorkspaceRequestError(404, 'Nothing is at that path'),
					retrying: false
				}
			},
			expanded: new Set(['/workspace/data'])
		});
		expect(screen.getByRole('status')).toHaveTextContent('This folder is no longer there');
		expect(screen.getByRole('status')).toHaveTextContent('Refresh the files');
	});

	it('says an open folder is empty', () => {
		show({
			folders: { '': ROOT, '/workspace/data': done({ path: '/workspace/data', entries: [] }, '/workspace/data') },
			expanded: new Set(['/workspace/data'])
		});
		expect(screen.getByText('Empty folder')).toBeInTheDocument();
	});

	it('opens a file in the canvas, and offers only Download for one over 10 MiB', () => {
		const { onOpen } = show();
		fireEvent.click(screen.getByRole('button', { name: 'fit.py Python · 12 kB' }));
		expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: '/workspace/fit.py', kind: 'file' }));
		const huge = screen.getAllByTestId('workspace-entry')[3];
		expect(huge).toHaveTextContent('CSV · 10 MB · too large to view here');
		expect(
			within(huge)
				.getAllByRole('button')
				.map((b) => b.getAttribute('aria-label'))
		).toEqual(['Download huge.csv']);
	});

	it('downloads a file, a folder and the whole workspace, busy until each settles', async () => {
		let finish = () => {};
		const onDownload = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				})
		);
		show({ onDownload });
		const file = screen.getByRole('button', { name: 'Download fit.py' });
		fireEvent.click(file);
		expect(onDownload).toHaveBeenLastCalledWith('/workspace/fit.py', 'file');
		expect(file).toBeDisabled();
		expect(file).toHaveAttribute('aria-busy', 'true');
		fireEvent.click(file);
		expect(onDownload).toHaveBeenCalledTimes(1);
		finish();
		await waitFor(() => expect(file).not.toBeDisabled());
		fireEvent.click(screen.getByRole('button', { name: 'Download data as a zip' }));
		expect(onDownload).toHaveBeenLastCalledWith('/workspace/data', 'zip');
		finish();
		fireEvent.click(screen.getByRole('button', { name: 'Download as zip' }));
		expect(onDownload).toHaveBeenLastCalledWith('', 'zip');
		expect(screen.getByRole('button', { name: 'Downloading…' })).toBeDisabled();
		finish();
		await waitFor(() => expect(screen.getByRole('button', { name: 'Download as zip' })).not.toBeDisabled());
	});

	it('refreshes, busy while it does, and keeps the listing with a later failure above it', () => {
		const { onRefresh } = show();
		fireEvent.click(screen.getByRole('button', { name: 'Refresh the files' }));
		expect(onRefresh).toHaveBeenCalled();
		cleanup();
		show({
			refreshing: true,
			folders: { '': { ...ROOT, error: new WorkspaceRequestError(409, 'busy') } as FolderState }
		});
		expect(screen.getByRole('button', { name: 'Refresh the files' })).toBeDisabled();
		expect(screen.getByRole('status')).toHaveTextContent('The agent is using the workspace');
		expect(screen.getByRole('list', { name: 'Workspace files' })).toBeInTheDocument();
	});

	it('brings the file that was open into view and focuses it, once', async () => {
		const scroll = vi.fn();
		Element.prototype.scrollIntoView = scroll;
		const { onFocused } = show({
			folders: { '': ROOT, '/workspace/data': DATA },
			expanded: new Set(['/workspace/data']),
			focusPath: '/workspace/data/survey.csv'
		});
		await waitFor(() => expect(onFocused).toHaveBeenCalled());
		expect(screen.getByRole('button', { name: 'survey.csv CSV · 2.0 kB' })).toHaveFocus();
		expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
	});
});
