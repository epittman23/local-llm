import {
	ChevronRight,
	CircleAlert,
	Download,
	File as FileIcon,
	Folder,
	MoreHorizontal,
	Pencil,
	RotateCw,
	Trash2
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ErrorDetails } from '@/components/common/failureToast';
import { Spinner } from '@/components/common/Spinner';
import { Tip } from '@/components/common/Tip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { RowButton } from '@/components/ui/row-button';
import { WEBUI_BASE_URL } from '@/lib/constants';
import { capitalizeFirstLetter, cn } from '@/lib/utils';
import { dayjs } from '@/lib/utils/dates';
import { formatFileSize } from '@/lib/utils/files';
import { type Breadcrumb, KB_DIR_MOVE, KB_FILE_MOVE, readMovePayload } from './knowledgeFiles';
import type { UploadingItem } from './useKnowledgeUploads';

export type KnowledgeFile = {
	id?: string;
	tempId?: string;
	name?: string;
	status?: string;
	meta?: { name?: string; size?: number };
	updated_at?: number;
	user?: { email?: string; name?: string };
};
export type KnowledgeDirectory = { id: string; name: string; created_at: number; updated_at: number };

const isMovePayload = (dt: DataTransfer | null) =>
	Boolean(dt?.types.includes(KB_FILE_MOVE) || dt?.types.includes(KB_DIR_MOVE));

/** An inline rename field: Enter or blur commits, Escape cancels. Space is kept from bubbling to the row. */
function RenameInput({
	initial,
	onCommit,
	onCancel
}: {
	initial: string;
	onCommit: (name: string) => void;
	onCancel: () => void;
}) {
	const [value, setValue] = useState(initial);
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => ref.current?.select(), []);
	return (
		<Input
			variant="bare"
			ref={ref}
			value={value}
			aria-label="Rename"
			onChange={(e) => setValue(e.target.value)}
			onKeyDown={(e) => {
				if (e.key === 'Enter') onCommit(value);
				if (e.key === 'Escape') onCancel();
				if (e.key === ' ') e.stopPropagation();
			}}
			onBlur={() => onCommit(value)}
			onClick={(e) => e.stopPropagation()}
		/>
	);
}

/** Ports KnowledgeBase/KnowledgeBreadcrumbs.svelte: root > folder > folder, each a drop target for moves. */
export function KnowledgeBreadcrumbs({
	rootLabel,
	breadcrumbs,
	onNavigate,
	onMove
}: {
	rootLabel: string;
	breadcrumbs: Breadcrumb[];
	onNavigate: (directoryId: string | null) => void;
	onMove: (payload: { kind: 'file' | 'dir'; id: string }, targetDirectoryId: string | null) => void;
}) {
	const [over, setOver] = useState<number | null>(null);
	const el = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (el.current) el.current.scrollLeft = el.current.scrollWidth;
	});

	const dropProps = (index: number, target: string | null) => ({
		onDragOver: (e: React.DragEvent) => {
			if (!isMovePayload(e.dataTransfer)) return;
			e.preventDefault();
			e.stopPropagation();
			setOver(index);
		},
		onDragLeave: () => setOver((cur) => (cur === index ? null : cur)),
		onDrop: (e: React.DragEvent) => {
			e.preventDefault();
			e.stopPropagation();
			setOver(null);
			const payload = readMovePayload(e.dataTransfer);
			if (payload) onMove(payload, target);
		}
	});
	const crumbActive = (active: boolean) => (active ? 'text-foreground' : 'text-foreground-muted');

	return (
		<div ref={el} className="flex min-w-0 flex-1 items-center overflow-x-auto">
			<Button
				variant="ghost"
				size="xs"
				className={cn('shrink-0', crumbActive(breadcrumbs.length === 0), over === -1 && 'bg-surface-3')}
				type="button"
				onClick={() => onNavigate(null)}
				{...dropProps(-1, null)}
			>
				{rootLabel}
			</Button>
			{breadcrumbs.map((crumb, i) => (
				<span key={crumb.id} className="flex items-center">
					<ChevronRight className="text-foreground-muted mx-0.5 size-3 shrink-0" />
					<Button
						variant="ghost"
						size="xs"
						className={cn('shrink-0', crumbActive(i === breadcrumbs.length - 1), over === i && 'bg-surface-3')}
						type="button"
						onClick={() => onNavigate(crumb.id)}
						{...dropProps(i, crumb.id)}
					>
						{crumb.name}
					</Button>
				</span>
			))}
		</div>
	);
}

/**
 * Ports KnowledgeBase/Files.svelte and DirectoryRow.svelte: directories first,
 * then files (with in-flight uploads on top). Double-click or the menu renames;
 * rows drag onto a directory or a breadcrumb to move. Directory drops accept
 * only the app's own move payloads, so dropping an OS file here falls through to
 * the page-level upload handler.
 */
export function KnowledgeFileList({
	files,
	uploading,
	directories,
	writeAccess,
	selectedFileId,
	onSelect,
	onDeleteFile,
	onRenameFile,
	onOpenDirectory,
	onRenameDirectory,
	onDeleteDirectory,
	onMove,
	onRetryUpload,
	onDismissUpload,
	showOwner = true
}: {
	files: KnowledgeFile[];
	uploading: UploadingItem[];
	directories: KnowledgeDirectory[];
	writeAccess: boolean;
	selectedFileId: string | null;
	onSelect: (fileId: string) => void;
	onDeleteFile: (fileId: string) => void;
	onRenameFile: (fileId: string, name: string) => void;
	onOpenDirectory: (id: string) => void;
	onRenameDirectory: (id: string, name: string) => void;
	onDeleteDirectory: (id: string) => void;
	onMove: (payload: { kind: 'file' | 'dir'; id: string }, targetDirectoryId: string | null) => void;
	onRetryUpload: (itemId: string) => void;
	onDismissUpload: (itemId: string) => void;
	/** Who added each file; off while the install has one account (WRD-4, S4-D1). */
	showOwner?: boolean;
}) {
	const [renamingFile, setRenamingFile] = useState<string | null>(null);
	const [renamingDir, setRenamingDir] = useState<string | null>(null);
	const [dropOver, setDropOver] = useState<string | null>(null);

	return (
		<div role="list" className="flex max-h-full w-full flex-col gap-px">
			{directories.map((dir) => (
				<div
					key={dir.id}
					role="listitem"
					draggable
					className={cn(
						'group hover:bg-muted/60 flex w-full cursor-pointer rounded-xl px-2 transition',
						dropOver === dir.id && 'bg-muted ring-1'
					)}
					onDragStart={(e) => e.dataTransfer.setData(KB_DIR_MOVE, JSON.stringify({ dirId: dir.id }))}
					onDoubleClick={() => writeAccess && setRenamingDir(dir.id)}
					onDragOver={(e) => {
						if (!isMovePayload(e.dataTransfer)) return;
						e.preventDefault();
						e.stopPropagation();
						setDropOver(dir.id);
					}}
					onDragLeave={() => setDropOver(null)}
					onDrop={(e) => {
						e.preventDefault();
						e.stopPropagation();
						setDropOver(null);
						const payload = readMovePayload(e.dataTransfer);
						// A directory dropped on itself is a no-op.
						if (payload && !(payload.kind === 'dir' && payload.id === dir.id)) onMove(payload, dir.id);
					}}
				>
					<div className="flex items-center">
						<Button
							variant="ghost"
							size="icon-xs"
							type="button"
							aria-label={`Open ${dir.name}`}
							onClick={() => onOpenDirectory(dir.id)}
						>
							<Folder className="size-3.5" />
						</Button>
					</div>
					<RowButton
						className="relative flex w-auto min-w-0 flex-1 flex-col items-stretch gap-0.5 p-2 sm:flex-row sm:items-center sm:justify-between sm:gap-2"
						onClick={() => renamingDir !== dir.id && onOpenDirectory(dir.id)}
					>
						<div className="min-w-0 truncate">
							{renamingDir === dir.id ? (
								<RenameInput
									initial={dir.name}
									onCancel={() => setRenamingDir(null)}
									onCommit={(name) => {
										setRenamingDir(null);
										if (name.trim() && name !== dir.name) onRenameDirectory(dir.id, name.trim());
									}}
								/>
							) : (
								dir.name
							)}
						</div>
						{/* A folder that was never dated (0) shows no time, rather than a bare 0. */}
						{dir.updated_at ? (
							<Tip content={dayjs(dir.updated_at * 1000).format('LLLL')}>
								<div className="text-foreground-muted text-dense shrink-0">
									{dayjs(dir.updated_at * 1000).fromNow()}
								</div>
							</Tip>
						) : null}
					</RowButton>
					{writeAccess && (
						<div className="flex items-center">
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button variant="ghost" size="icon-xs" type="button" aria-label={`${dir.name} menu`}>
										<MoreHorizontal className="size-3.5" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="min-w-36">
									<DropdownMenuItem onSelect={() => setRenamingDir(dir.id)}>
										<Pencil />
										Rename
									</DropdownMenuItem>
									<DropdownMenuSeparator />
									<DropdownMenuItem variant="destructive" onSelect={() => onDeleteDirectory(dir.id)}>
										<Trash2 />
										Delete
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					)}
				</div>
			))}

			{uploading.map((item) => {
				const failed = item.status === 'failed';
				return (
					<div
						key={item.itemId}
						role="listitem"
						// Retry turns the row's buttons into a spinner; focus waits on the row (A11Y-1).
						tabIndex={-1}
						data-upload-status={item.status}
						className={cn(
							'flex w-full gap-2 rounded-xl px-2 py-2',
							failed ? 'flex-wrap items-start gap-y-1' : 'items-center'
						)}
					>
						{failed ? (
							<>
								<CircleAlert aria-hidden className="text-danger mt-0.5 size-4 shrink-0" />
								<div className="min-w-0 flex-1 max-sm:basis-[calc(100%-1.5rem)]">
									<div className="truncate">{item.name}</div>
									<div className="text-dense text-foreground-muted">{item.reason}</div>
									{item.detail && (
										<div className="text-foreground-muted">
											<ErrorDetails detail={item.detail} />
										</div>
									)}
								</div>
								<div className="flex shrink-0 items-center gap-1 max-sm:ms-5">
									{!item.duplicate && (
										<Button
											variant="outline"
											size="sm"
											type="button"
											onClick={(e) => {
												(e.currentTarget.closest('[role="listitem"]') as HTMLElement | null)?.focus();
												onRetryUpload(item.itemId);
											}}
										>
											<RotateCw aria-hidden />
											Retry
											<span className="sr-only"> {item.name}</span>
										</Button>
									)}
									<Button variant="ghost" size="sm" type="button" onClick={() => onDismissUpload(item.itemId)}>
										Dismiss
										<span className="sr-only"> {item.name}</span>
									</Button>
								</div>
							</>
						) : (
							<>
								<Spinner className="size-3.5 shrink-0" />
								<span className="min-w-0 flex-1 truncate">{item.name}</span>
								<span className="text-dense text-foreground-muted shrink-0">
									{item.status === 'processing' ? 'Processing…' : 'Uploading…'}
								</span>
							</>
						)}
					</div>
				);
			})}

			{files.map((file) => {
				const fileId = file.id ?? file.tempId;
				const name = file.name ?? file.meta?.name ?? '';
				const isUploading = file.status === 'uploading';
				return (
					<div
						key={fileId}
						role="listitem"
						draggable
						className={cn(
							'flex w-full cursor-pointer rounded-xl px-2 transition hover:bg-muted/60',
							selectedFileId === fileId && 'bg-muted/60'
						)}
						onDragStart={(e) => fileId && e.dataTransfer.setData(KB_FILE_MOVE, JSON.stringify({ fileId }))}
					>
						<div className="flex items-center">
							{isUploading ? (
								<Spinner className="size-3.5" />
							) : (
								<Button
									variant="ghost"
									size="icon-xs"
									type="button"
									aria-label={`Open ${name}`}
									onClick={() => fileId && onSelect(fileId)}
								>
									<FileIcon className="size-3.5" />
								</Button>
							)}
						</div>
						{/* LAY-4: at 390 the name has the row's width, with size and date on a second line. */}
						<RowButton
							className="relative flex w-auto min-w-0 flex-1 flex-col items-stretch gap-0.5 p-2 sm:flex-row sm:items-center sm:justify-between sm:gap-2"
							onClick={() => renamingFile === null && fileId && onSelect(fileId)}
							onDoubleClick={() => writeAccess && setRenamingFile(fileId ?? null)}
						>
							<div className="min-w-0 truncate">
								{renamingFile === fileId ? (
									<RenameInput
										initial={name}
										onCancel={() => setRenamingFile(null)}
										onCommit={(next) => {
											setRenamingFile(null);
											if (fileId && next.trim()) onRenameFile(fileId, next.trim());
										}}
									/>
								) : (
									name
								)}
							</div>
							<div className="text-foreground-muted text-dense flex shrink-0 items-center gap-1.5">
								{file.meta?.size ? <span>{formatFileSize(file.meta.size)}</span> : null}
								{file.meta?.size && file.updated_at ? <span aria-hidden>·</span> : null}
								{file.updated_at && (
									<Tip content={dayjs(file.updated_at * 1000).format('LLLL')}>
										<span>{dayjs(file.updated_at * 1000).fromNow()}</span>
									</Tip>
								)}
								{showOwner && file.user && (
									<Tip content={file.user.email ?? 'Deleted User'} side="top">
										<span className="truncate">
											· By {capitalizeFirstLetter(file.user.name ?? file.user.email ?? 'Deleted User')}
										</span>
									</Tip>
								)}
							</div>
						</RowButton>
						{writeAccess && (
							<div className="flex items-center">
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<Button variant="ghost" size="icon-xs" type="button" aria-label={`${name} menu`}>
											<MoreHorizontal className="size-3.5" />
										</Button>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" className="min-w-36">
										<DropdownMenuItem onSelect={() => setRenamingFile(fileId ?? null)}>
											<Pencil />
											Rename
										</DropdownMenuItem>
										<DropdownMenuItem
											onSelect={() =>
												window.open(
													`${WEBUI_BASE_URL}/api/v1/files/${encodeURIComponent(fileId ?? '')}/content`,
													'_blank'
												)
											}
										>
											<Download />
											Download
										</DropdownMenuItem>
										<DropdownMenuSeparator />
										<DropdownMenuItem variant="destructive" onSelect={() => fileId && onDeleteFile(fileId)}>
											<Trash2 />
											Remove
										</DropdownMenuItem>
									</DropdownMenuContent>
								</DropdownMenu>
							</div>
						)}
					</div>
				);
			})}
		</div>
	);
}
