import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import saveAs from 'file-saver';
import { DownloadIcon, EyeIcon, FilePlusIcon, Trash2Icon } from 'lucide-react';
import { useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { toastFailure } from '@/components/common/failureToast';
import { LoadFailed } from '@/components/common/LoadFailed';
import { Spinner } from '@/components/common/Spinner';
import { Tip } from '@/components/common/Tip';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle
} from '@/components/ui/dialog';
import {
	addSkillFiles,
	deleteSkillFile,
	downloadSkillZip,
	getSkillFile,
	getSkillFiles,
	type SkillFileInfo
} from '@/lib/apis/skills';
import { useAuthStore } from '@/lib/stores/authStore';

/** What a skill may hold (D4), said wherever files are added. */
export const SKILL_LIMITS = 'Up to 500 files, 10 MiB a file and 50 MiB a skill.';

/** 12595 -> "12.3 KiB" (WRD-5). */
export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ['KiB', 'MiB', 'GiB'];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(1)} ${units[unit]}`;
}

const VIEW_MAX = 1024 * 1024;
const TEXT_EXTENSIONS = new Set(
	'md txt json yaml yml toml ini cfg conf csv tsv xml html htm css js mjs ts tsx jsx py r rb sh bash sql log tex rst'.split(
		' '
	)
);
/** Only small files with a text-like name open in the viewer; anything else is downloaded. */
export const canView = (file: SkillFileInfo) => {
	const name = file.path.split('/').pop() ?? '';
	const ext = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : '';
	return file.size <= VIEW_MAX && TEXT_EXTENSIONS.has(ext);
};

function FileViewer({ id, path, onClose }: { id: string; path: string | null; onClose: () => void }) {
	const token = useAuthStore((s) => s.token) ?? '';
	const text = useQuery({
		queryKey: ['skill-file', id, path],
		queryFn: async () => (await getSkillFile(token, id, path ?? '')).text(),
		enabled: path !== null,
		gcTime: 0
	});

	return (
		<Dialog open={path !== null} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle className="font-mono break-all">{path}</DialogTitle>
					<DialogDescription>Read only. To change a file, add it again.</DialogDescription>
				</DialogHeader>
				<DialogBody>
					{text.isError ? (
						<LoadFailed what="this file" error={text.error} onRetry={() => text.refetch()} retrying={text.isFetching} />
					) : text.data === undefined ? (
						<Spinner />
					) : (
						// A read-only textarea scrolls and takes focus without extra roles (DAT-6).
						<textarea
							readOnly
							value={text.data}
							aria-label={`Contents of ${path}`}
							className="bg-surface-1 h-[60dvh] w-full resize-none rounded-lg border border-border-control p-3 font-mono text-dense"
						/>
					)}
				</DialogBody>
			</DialogContent>
		</Dialog>
	);
}

/**
 * The Files section of a saved skill's editor (Phase 2): its other files by
 * path with sizes, Add files, and per file View (text only), Download and
 * Delete (confirmed). Read-only users get the list and the downloads.
 */
export function SkillFiles({ id, readOnly }: { id: string; readOnly: boolean }) {
	const token = useAuthStore((s) => s.token) ?? '';
	const queryClient = useQueryClient();
	const picker = useRef<HTMLInputElement>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const [viewing, setViewing] = useState<string | null>(null);
	const key = ['skill-files', id];

	const files = useQuery({
		queryKey: key,
		queryFn: async () =>
			[...((await getSkillFiles(token, id)) as SkillFileInfo[])].sort((a, b) => a.path.localeCompare(b.path))
	});

	const add = useMutation({
		mutationFn: (picked: File[]) => addSkillFiles(token, id, picked),
		onSuccess: (list) => queryClient.setQueryData(key, list),
		onError: (error) => toastFailure("Couldn't add the files.", error)
	});
	const remove = useMutation({
		mutationFn: (path: string) => deleteSkillFile(token, id, path),
		onSuccess: (_, path) =>
			queryClient.setQueryData(key, (old: SkillFileInfo[] | undefined) => old?.filter((f) => f.path !== path)),
		onError: (error, path) => toastFailure(`Couldn't delete ${path}.`, error)
	});

	const download = async (path: string) => {
		try {
			saveAs(await getSkillFile(token, id, path), path.split('/').pop() ?? path);
		} catch (error) {
			toastFailure(`Couldn't download ${path}.`, error);
		}
	};
	const downloadZip = async () => {
		try {
			saveAs(await downloadSkillZip(token, id), `${id}.zip`);
		} catch (error) {
			toastFailure("Couldn't download the skill as a zip.", error);
		}
	};

	const list = files.data ?? [];
	const addButton = (
		<Button type="button" variant="outline" size="sm" onClick={() => picker.current?.click()} disabled={add.isPending}>
			<FilePlusIcon aria-hidden />
			{add.isPending ? 'Adding…' : 'Add files'}
		</Button>
	);

	return (
		<section aria-labelledby="skill-files-heading" className="shrink-0 px-1 pt-3">
			<ConfirmDialog
				open={deleting !== null}
				onOpenChange={(open) => !open && setDeleting(null)}
				title={`Delete “${deleting ?? ''}”?`}
				confirmLabel="Delete file"
				destructive
				onConfirm={() => {
					if (deleting) remove.mutate(deleting);
					setDeleting(null);
				}}
			>
				The skill loses this file. It can't be undone.
			</ConfirmDialog>
			<FileViewer id={id} path={viewing} onClose={() => setViewing(null)} />
			<input
				ref={picker}
				type="file"
				multiple
				hidden
				aria-label="Choose files to add"
				onChange={(e) => {
					const picked = [...(e.target.files ?? [])];
					e.target.value = '';
					if (picked.length) add.mutate(picked);
				}}
			/>

			<div className="flex flex-wrap items-center justify-between gap-2 pb-1.5">
				<h2 id="skill-files-heading" className="text-sm leading-none font-medium">
					Files
				</h2>
				<div className="flex items-center gap-1.5">
					{!readOnly && list.length > 0 && addButton}
					<Button type="button" variant="outline" size="sm" onClick={downloadZip}>
						<DownloadIcon aria-hidden />
						Download as zip
					</Button>
				</div>
			</div>

			{files.isError ? (
				<LoadFailed what="the files" error={files.error} onRetry={() => files.refetch()} retrying={files.isFetching} />
			) : files.data === undefined ? (
				<div className="flex justify-center py-4">
					<Spinner />
				</div>
			) : list.length === 0 ? (
				<div className="border-border-control flex flex-col items-start gap-2 rounded-lg border border-dashed p-3">
					<p className="text-foreground-muted text-dense">
						No other files. Scripts, templates and reference documents the instructions point to belong here.
						{!readOnly && ` ${SKILL_LIMITS}`}
					</p>
					{!readOnly && addButton}
				</div>
			) : (
				<>
					<ul className="border-border-control divide-border-control max-h-48 divide-y overflow-y-auto rounded-lg border">
						{list.map((file) => (
							<li key={file.path} className="flex min-h-9 items-center gap-2 px-3 py-1">
								<span className="min-w-0 flex-1 truncate font-mono text-dense" title={file.path}>
									{file.path}
								</span>
								<span className="text-foreground-muted shrink-0 text-caption">{formatSize(file.size)}</span>
								{canView(file) && (
									<Tip content="View">
										<Button
											type="button"
											variant="ghost"
											size="icon-sm"
											aria-label={`View ${file.path}`}
											onClick={() => setViewing(file.path)}
										>
											<EyeIcon />
										</Button>
									</Tip>
								)}
								<Tip content="Download">
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={`Download ${file.path}`}
										onClick={() => download(file.path)}
									>
										<DownloadIcon />
									</Button>
								</Tip>
								{!readOnly && (
									<Tip content="Delete">
										<Button
											type="button"
											variant="ghost"
											size="icon-sm"
											aria-label={`Delete ${file.path}`}
											onClick={() => setDeleting(file.path)}
										>
											<Trash2Icon />
										</Button>
									</Tip>
								)}
							</li>
						))}
					</ul>
					{!readOnly && <p className="text-foreground-muted pt-1 text-caption">{SKILL_LIMITS}</p>}
				</>
			)}
		</section>
	);
}
