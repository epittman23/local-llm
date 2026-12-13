import saveAs from 'file-saver';
import { toastFailure } from '@/components/common/failureToast';
import { getWorkspaceFileBlob, getWorkspaceZip, WorkspaceRequestError } from '@/lib/apis/sandbox';
import { baseName } from '@/lib/chat/workspaceTree';

/** What a failed download says (FBK-4): what failed, and why when the status tells. */
export function downloadFailure(name: string, error: unknown, zip: boolean): string {
	switch (WorkspaceRequestError.statusOf(error)) {
		case 409:
			return 'The agent is using the workspace. Try again in a moment.';
		case 413:
			return zip
				? `“${name}” is over 500 MiB, too large to download as a zip.`
				: `“${name}” is over 500 MiB, too large to download here.`;
		case 404:
			return `Couldn't download “${name}”. It may have been moved or removed.`;
		case 503:
			// No sandbox, or one that could not read or zip it: the server's words, behind Details, say which.
			return zip
				? `Couldn't download “${name}” as a zip. The sandbox couldn't make it.`
				: `Couldn't download “${name}”. The sandbox couldn't read it.`;
		default:
			return zip ? `Couldn't download “${name}” as a zip. Try again.` : `Couldn't download “${name}”. Try again.`;
	}
}

/**
 * Saves a workspace file, or a folder as a zip (the empty path is the whole
 * workspace): fetched with the token, then saved from its bytes. A failure is
 * a toast with the server's words behind Details. Settles either way.
 */
export async function downloadWorkspace(
	token: string,
	chatId: string,
	path: string,
	kind: 'file' | 'zip'
): Promise<void> {
	const name = baseName(path) || 'workspace';
	try {
		if (kind === 'zip') saveAs(await getWorkspaceZip(token, chatId, path), `${name}.zip`);
		else saveAs(await getWorkspaceFileBlob(token, chatId, path), name);
	} catch (error) {
		toastFailure(downloadFailure(name, error, kind === 'zip'), error);
	}
}
