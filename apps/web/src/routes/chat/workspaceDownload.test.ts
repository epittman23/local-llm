import saveAs from 'file-saver';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toastFailure } from '@/components/common/failureToast';
import { ServerUnreachableError } from '@/lib/apis/errors';
import { getWorkspaceFileBlob, getWorkspaceZip, WorkspaceRequestError } from '@/lib/apis/sandbox';
import { downloadFailure, downloadWorkspace } from './workspaceDownload';

vi.mock('file-saver', () => ({ default: vi.fn() }));
vi.mock('@/components/common/failureToast', () => ({ toastFailure: vi.fn() }));
vi.mock('@/lib/apis/sandbox', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/apis/sandbox')>()),
	getWorkspaceFileBlob: vi.fn(),
	getWorkspaceZip: vi.fn()
}));

afterEach(() => vi.clearAllMocks());

describe('downloadWorkspace', () => {
	it('saves a file under its name, a folder as <name>.zip and the root as workspace.zip', async () => {
		const blob = new Blob(['x']);
		vi.mocked(getWorkspaceFileBlob).mockResolvedValue(blob);
		vi.mocked(getWorkspaceZip).mockResolvedValue(blob);
		await downloadWorkspace('t', 'c1', '/workspace/data/survey.csv', 'file');
		await downloadWorkspace('t', 'c1', '/workspace/data', 'zip');
		await downloadWorkspace('t', 'c1', '', 'zip');
		expect(getWorkspaceFileBlob).toHaveBeenCalledWith('t', 'c1', '/workspace/data/survey.csv');
		expect(vi.mocked(saveAs).mock.calls.map((c) => c[1])).toEqual(['survey.csv', 'data.zip', 'workspace.zip']);
		expect(toastFailure).not.toHaveBeenCalled();
	});

	it('says a failure in a toast, with the server words behind Details', async () => {
		const error = new WorkspaceRequestError(413, 'Too large');
		vi.mocked(getWorkspaceZip).mockRejectedValue(error);
		await downloadWorkspace('t', 'c1', '/workspace/data', 'zip');
		expect(saveAs).not.toHaveBeenCalled();
		expect(toastFailure).toHaveBeenCalledWith('“data” is over 500 MiB, too large to download as a zip.', error);
	});
});

describe('downloadFailure', () => {
	it('says why when the status tells, and what failed otherwise', () => {
		const status = (n: number) => new WorkspaceRequestError(n, 'x');
		expect(downloadFailure('a.py', status(409), false)).toBe(
			'The agent is using the workspace. Try again in a moment.'
		);
		expect(downloadFailure('a.py', status(404), false)).toBe(
			"Couldn't download “a.py”. It may have been moved or removed."
		);
		expect(downloadFailure('big.bin', status(413), false)).toBe(
			'“big.bin” is over 500 MiB, too large to download here.'
		);
		expect(downloadFailure('a.py', status(503), false)).toBe("Couldn't download “a.py”. The sandbox couldn't read it.");
		expect(downloadFailure('data', status(503), true)).toBe(
			"Couldn't download “data” as a zip. The sandbox couldn't make it."
		);
		expect(downloadFailure('a.py', new ServerUnreachableError(), false)).toBe("Couldn't download “a.py”. Try again.");
		expect(downloadFailure('data', status(500), true)).toBe("Couldn't download “data” as a zip. Try again.");
	});
});
