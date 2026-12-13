import { DownloadIcon, ExternalLinkIcon, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { CanvasDocument } from '@/lib/chat/documents';
import { useAuthStore } from '@/lib/stores/authStore';
import { downloadWorkspace } from '../../workspaceDownload';
import { contentUrl, fileIdOf, formatSize, kindIcon, workspaceOf } from '../present';

/**
 * Download for a workspace file: its bytes are fetched with the token and
 * saved, so the button is busy until they arrive (ACT-5). A failure is a toast.
 */
export function WorkspaceDownloadButton({
	doc,
	size = 'default',
	label = `Download ${doc.name}`
}: {
	doc: CanvasDocument;
	size?: 'default' | 'sm';
	label?: string;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const [busy, setBusy] = useState(false);
	const workspace = workspaceOf(doc);
	if (!workspace) return null;
	const run = async () => {
		if (busy) return;
		setBusy(true);
		try {
			await downloadWorkspace(token, workspace.chatId, workspace.path, 'file');
		} finally {
			setBusy(false);
		}
	};
	return (
		<Button
			type="button"
			variant="outline"
			size={size}
			aria-label={label}
			aria-busy={busy}
			disabled={busy}
			onClick={() => void run()}
		>
			{busy ? (
				<Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
			) : (
				<DownloadIcon aria-hidden />
			)}
			{busy ? 'Downloading…' : 'Download'}
		</Button>
	);
}

/** Anything the canvas cannot show (CNV-4): its name, its size and a Download button. The server always sends the file as an attachment. */
export function DownloadView({ doc }: { doc: CanvasDocument }) {
	const id = fileIdOf(doc);
	const Icon = kindIcon(doc);
	const size = formatSize(doc.bytes);
	return (
		<div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
			<Icon aria-hidden className="text-foreground-muted size-6" />
			<div className="min-w-0 max-w-full">
				<p className="font-strong truncate" title={doc.name}>
					{doc.name}
				</p>
				{size ? <p className="text-dense text-foreground-muted">{size}</p> : null}
			</div>
			{id !== null && doc.source.type === 'knowledge' && doc.kind === 'pdf' && doc.source.page !== undefined && (
				<Button asChild variant="outline">
					<a href={`${contentUrl(id)}#page=${doc.source.page}`} target="_blank" rel="noopener noreferrer">
						<ExternalLinkIcon aria-hidden />
						Open at page {doc.source.page}
					</a>
				</Button>
			)}
			{id !== null && (
				<Button asChild variant="outline">
					<a href={contentUrl(id, true)} download={doc.name} aria-label={`Download ${doc.name}`}>
						<DownloadIcon aria-hidden />
						Download
					</a>
				</Button>
			)}
			<WorkspaceDownloadButton doc={doc} />
		</div>
	);
}
