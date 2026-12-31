import { useCallback, useDeferredValue, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { type CanvasDocument, chatDocuments, KNOWLEDGE_ID, knowledgeDocument } from '@/lib/chat/documents';
import type { Message } from '@/lib/chat/history';
import { workspaceDocument, workspacePathOf } from '@/lib/chat/workspaceTree';

export type CanvasState = {
	/** Every document of the branch, oldest first. A knowledge file a reply cited is not one of them: it opens by its address. */
	documents: CanvasDocument[];
	/** The `?canvas=` parameter: the open document's id. */
	openId: string | null;
	doc: CanvasDocument | null;
	/** An id is open, the chat has loaded, and it has no such document (NAV-3). */
	gone: boolean;
	/** A card click or a menu choice pushes a history entry, so Back restores; auto-open replaces. */
	open: (id: string, opts?: { replace?: boolean }) => void;
	close: () => void;
};

/**
 * The canvas's state, kept in the address (CNV-7): `?canvas=<id>`. It reads
 * and writes that one parameter and leaves the page's others alone. `file:<uuid>`
 * is a knowledge file the branch cites (read-only, outside the list); any other
 * `file:` id is gone, and the server checks access when the file is fetched. `messages`
 * is the branch shown; `loading` is whether the chat is still loading, since
 * until then a missing document may just not have arrived. `ws:<path>` is a
 * file of the chat's workspace (`workspace`: the saved chat's id, and the size
 * the Files section listed for a path); it is no document without a saved chat.
 */
export function useCanvas(
	messages: Message[],
	loading: boolean,
	workspace?: { chatId: string | null; sizeOf: (path: string) => number | null }
): CanvasState {
	const [params, setParams] = useSearchParams();
	const openId = params.get('canvas') || null;
	// Lexing every message for its blocks is not urgent: the reply paints first.
	const deferred = useDeferredValue(messages);
	const documents = useMemo(() => chatDocuments(deferred), [deferred]);
	const workspaceChatId = workspace?.chatId ?? null;
	const workspacePath = workspacePathOf(openId);
	const workspaceBytes = workspacePath !== null ? (workspace?.sizeOf(workspacePath) ?? null) : null;
	const doc = useMemo(() => {
		if (!openId) return null;
		if (workspacePath !== null)
			return workspaceChatId ? workspaceDocument(workspaceChatId, workspacePath, workspaceBytes) : null;
		const known = documents.find((d) => d.id === openId);
		if (known) return known;
		// A file open while the reply edits it again, or an old link to it: it stays as it was, so
		// nothing being read or edited there moves. Its card opens the newest one.
		const earlier = documents.flatMap((d) => d.earlier ?? []).find((d) => d.id === openId);
		if (earlier) return earlier;
		const fileId = KNOWLEDGE_ID.exec(openId)?.[1];
		return fileId ? knowledgeDocument(deferred, fileId, documents) : null;
	}, [documents, deferred, openId, workspacePath, workspaceChatId, workspaceBytes]);

	const open = useCallback(
		(id: string, opts?: { replace?: boolean }) =>
			setParams(
				(prev) => {
					const next = new URLSearchParams(prev);
					next.set('canvas', id);
					return next;
				},
				{ replace: opts?.replace ?? false }
			),
		[setParams]
	);
	// A cited file that is also one of the chat's own documents opens as that document: the address moves to its
	// own id (replacing the entry), so the open card and the file menu agree with it.
	useEffect(() => {
		if (doc && openId && doc.id !== openId) open(doc.id, { replace: true });
	}, [doc, openId, open]);
	const close = useCallback(
		() =>
			setParams((prev) => {
				const next = new URLSearchParams(prev);
				next.delete('canvas');
				return next;
			}),
		[setParams]
	);

	return { documents, openId, doc, gone: openId !== null && !loading && doc === null, open, close };
}
