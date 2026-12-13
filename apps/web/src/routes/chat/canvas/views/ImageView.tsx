import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { errorMessage } from '@/lib/apis/errors';
import { getWorkspaceFileBlob } from '@/lib/apis/sandbox';
import type { CanvasDocument } from '@/lib/chat/documents';
import { rasterType } from '@/lib/chat/workspaceTree';
import { useAuthStore } from '@/lib/stores/authStore';
import { contentUrl, fileIdOf, workspaceOf } from '../present';
import { Loading, Note } from './parts';

/**
 * A workspace image as an object URL: its bytes fetched with the token, typed
 * by its extension (only a raster type: an SVG never gets here, see
 * `workspaceDocument`), and revoked when the view goes.
 */
function useWorkspaceImage(doc: CanvasDocument) {
	const token = useAuthStore((s) => s.token) ?? '';
	const workspace = workspaceOf(doc);
	const type = rasterType(doc.name);
	const blob = useQuery({
		queryKey: ['workspace-file-blob', workspace?.chatId, workspace?.path],
		queryFn: ({ signal }) => getWorkspaceFileBlob(token, workspace?.chatId ?? '', workspace?.path ?? '', signal, true),
		enabled: workspace !== null && type !== null,
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 30_000,
		retry: false
	});
	const [url, setUrl] = useState<string | null>(null);
	useEffect(() => {
		if (!blob.data || !type) return;
		const next = URL.createObjectURL(new Blob([blob.data], { type }));
		setUrl(next);
		return () => {
			URL.revokeObjectURL(next);
			setUrl(null);
		};
	}, [blob.data, type]);
	return { url, error: blob.isError ? blob.error : null };
}

function WorkspaceImage({ doc }: { doc: CanvasDocument }) {
	const { url, error } = useWorkspaceImage(doc);
	if (error) return <Note>Could not show this image: {errorMessage(error)}</Note>;
	if (!url) return <Loading />;
	return <Fitted src={url} alt={doc.name} />;
}

function Fitted({ src, alt }: { src: string; alt: string }) {
	return (
		<div className="bg-surface-1 flex h-full items-center justify-center overflow-auto p-3">
			<img src={src} alt={alt} className="max-h-full max-w-full object-contain" />
		</div>
	);
}

/**
 * An image file fitted to the canvas (CNV-4), always as an `<img>` from the
 * content route, an SVG file included: never inline markup, never a frame, so
 * a drawing's script cannot run. The surround is the theme's surface. A
 * workspace image is fetched with the token and shown from its bytes.
 */
export function ImageView({ doc }: { doc: CanvasDocument }) {
	if (doc.source.type === 'workspace') return <WorkspaceImage doc={doc} />;
	const id = fileIdOf(doc);
	if (id === null) return null;
	return <Fitted src={contentUrl(id)} alt={doc.name} />;
}
