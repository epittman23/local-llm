import { useQuery } from '@tanstack/react-query';
import { getSandboxOutputText, getWorkspaceFileText } from '@/lib/apis/sandbox';
import type { CanvasDocument } from '@/lib/chat/documents';
import { useAuthStore } from '@/lib/stores/authStore';
import { fileIdOf, workspaceOf } from '../present';

const WORKSPACE_TEXT_KEEP_MS = 30_000;

/**
 * A file document's start as text, at most `cap` bytes (GET /files/{id}/content),
 * keyed by file id so an upload and an output share the entry. A fenced block
 * has its text already and is never fetched; no document is asked for nothing.
 * A workspace file is read from the workspace's file route, keyed by its chat
 * and path, and kept only briefly, so opening it again later reads it again.
 */
export function useDocumentText(doc: CanvasDocument | null, cap: number) {
	const token = useAuthStore((s) => s.token) ?? '';
	const fileId = doc ? fileIdOf(doc) : null;
	const workspace = doc ? workspaceOf(doc) : null;
	return useQuery({
		queryKey: workspace
			? ['workspace-file-text', workspace.chatId, workspace.path, cap]
			: ['sandbox-output-text', fileId, cap],
		queryFn: ({ signal }) =>
			workspace
				? getWorkspaceFileText(token, workspace.chatId, workspace.path, cap, signal)
				: getSandboxOutputText(token, fileId as string, cap, signal),
		enabled: fileId !== null || workspace !== null,
		staleTime: Number.POSITIVE_INFINITY,
		// The workspace changes as the agent works: a file opened again later is read again.
		gcTime: workspace ? WORKSPACE_TEXT_KEEP_MS : undefined,
		retry: false
	});
}
