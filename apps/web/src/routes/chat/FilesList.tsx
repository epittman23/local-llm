import {
	ChevronRightIcon,
	DownloadIcon,
	FileQuestionIcon,
	FolderDownIcon,
	FolderIcon,
	FolderOpenIcon,
	Link2Icon,
	Loader2,
	RotateCwIcon
} from 'lucide-react';
import { createContext, type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react';
import { errorText } from '@/components/common/failureToast';
import { ListEmptyState } from '@/components/common/ListChrome';
import { failureCause, LoadFailed } from '@/components/common/LoadFailed';
import { ShowMore } from '@/components/common/ShowMore';
import { Tip } from '@/components/common/Tip';
import { Button } from '@/components/ui/button';
import { RowButton } from '@/components/ui/row-button';
import { StatusNotice } from '@/components/ui/status-notice';
import { WorkspaceRequestError } from '@/lib/apis/sandbox';
import {
	canOpenName,
	canView,
	ROOT_PATH,
	type WorkspaceEntry,
	type WorkspaceListing,
	workspaceDocument
} from '@/lib/chat/workspaceTree';
import { cn } from '@/lib/utils';
import { formatSize, kindIcon, kindLabel } from './canvas/present';
import type { FolderState } from './useWorkspaceFiles';

type DownloadKind = 'file' | 'zip';

type FilesActions = {
	folders: Record<string, FolderState>;
	expanded: ReadonlySet<string>;
	busy: ReadonlySet<string>;
	onToggle: (path: string) => void;
	onRetry: (path: string) => void;
	onOpen: (entry: WorkspaceEntry) => void;
	download: (path: string, kind: DownloadKind) => void;
	rowRef: (path: string) => (el: HTMLElement | null) => void;
};

const FilesContext = createContext<FilesActions | null>(null);

function useFiles(): FilesActions {
	const files = useContext(FilesContext);
	if (!files) throw new Error('FilesList rows need FilesList around them');
	return files;
}

/** A file's kind as a person says it: "Python", "CSV", "Image"; an SVG is named as one, although it is shown as source. */
function fileKind(entry: WorkspaceEntry): string {
	if (/\.svg$/i.test(entry.name)) return 'SVG';
	return kindLabel(workspaceDocument('', entry.path));
}

/** What a refusal means for the workspace, in words (FBK-4), or null for a failure LoadFailed explains. */
function problemOf(
	error: unknown,
	root: boolean
): { tone: 'warning' | 'danger'; title: string; text: string; details: boolean } | null {
	const status = WorkspaceRequestError.statusOf(error);
	// A folder listed before and gone since (the agent moved or removed it).
	if (status === 404 && !root)
		return {
			tone: 'danger',
			title: 'This folder is no longer there',
			text: 'The agent may have moved or removed it. Refresh the files to see the sandbox as it is now.',
			details: false
		};
	switch (status) {
		case 409:
			return {
				tone: 'warning',
				title: 'The agent is using the sandbox',
				text: 'A reply is running a command in it. Try again in a moment.',
				details: false
			};
		case 503:
			return {
				tone: 'danger',
				title: "Couldn't open the sandbox",
				text: "The code sandbox may not be set up on this machine, or it couldn't read the files. Details has the server's reason.",
				// No sandbox, or a running one that could not read the workspace: the server's words say which.
				details: true
			};
		case 404:
			return {
				tone: 'danger',
				title: "Couldn't load the sandbox files",
				text: "This chat's sandbox isn't available. It may have been removed.",
				details: true
			};
		default:
			return null;
	}
}

function TryAgain({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
	return (
		<Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={retrying} aria-busy={retrying}>
			{retrying ? (
				<Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
			) : (
				<RotateCwIcon aria-hidden />
			)}
			{retrying ? 'Trying again…' : 'Try again'}
		</Button>
	);
}

/**
 * A listing that failed (STA-4): busy, no sandbox and a workspace that is not
 * there are said in words with Try again; anything else is LoadFailed at the
 * root and a short notice in a folder.
 */
function FolderProblem({
	error,
	retrying,
	onRetry,
	root
}: {
	error: unknown;
	retrying: boolean;
	onRetry: () => void;
	root: boolean;
}) {
	const problem = problemOf(error, root);
	if (!problem && root)
		return <LoadFailed what="the sandbox files" error={error} onRetry={onRetry} retrying={retrying} />;
	const shown = problem ?? {
		tone: 'danger' as const,
		title: "Couldn't open this folder",
		text: failureCause(error).cause,
		details: true
	};
	return (
		<StatusNotice
			tone={shown.tone}
			title={shown.title}
			details={shown.details ? errorText(error) : null}
			action={<TryAgain retrying={retrying} onRetry={onRetry} />}
			className={root ? undefined : 'my-1'}
		>
			<p>{shown.text}</p>
		</StatusNotice>
	);
}

function DownloadButton({ path, name, kind }: { path: string; name: string; kind: DownloadKind }) {
	const { busy, download } = useFiles();
	const working = busy.has(`${kind}:${path}`);
	const label = kind === 'zip' ? `Download ${name} as a zip` : `Download ${name}`;
	return (
		<Tip content={label}>
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				aria-label={label}
				aria-busy={working}
				disabled={working}
				onClick={() => download(path, kind)}
			>
				{working ? (
					<Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
				) : kind === 'zip' ? (
					<FolderDownIcon aria-hidden />
				) : (
					<DownloadIcon aria-hidden />
				)}
			</Button>
		</Tip>
	);
}

/** A row's picture, name and second line; the name is cut with an ellipsis and whole in its title (TYP-7). */
function RowText({ icon, name, meta }: { icon: ReactNode; name: string; meta?: string }) {
	return (
		<>
			{icon}
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate" title={name}>
					{name}
				</span>
				{meta && <span className="text-caption text-foreground-muted tabular-nums">{meta}</span>}
			</span>
		</>
	);
}

const ROW = 'flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 pointer-coarse:min-h-11';
/** The chevron's room, so a file's icon lines up with a folder's. */
const SPACER = <span aria-hidden className="size-4 shrink-0" />;

function FileRow({ entry }: { entry: WorkspaceEntry }) {
	const { onOpen, rowRef } = useFiles();
	const kind = fileKind(entry);
	const size = formatSize(entry.size);
	if (!canView(entry)) {
		const Icon = kindIcon(workspaceDocument('', entry.path));
		return (
			<>
				<div className={ROW} ref={rowRef(entry.path)}>
					{SPACER}
					<RowText
						icon={<Icon aria-hidden className="text-foreground-muted size-4 shrink-0" />}
						name={entry.name}
						meta={`${kind} · ${size} · too large to view here`}
					/>
				</div>
				<DownloadButton path={entry.path} name={entry.name} kind="file" />
			</>
		);
	}
	const Icon = kindIcon(workspaceDocument('', entry.path));
	return (
		<>
			<RowButton className={ROW} ref={rowRef(entry.path)} onClick={() => onOpen(entry)}>
				{SPACER}
				<RowText
					icon={<Icon aria-hidden className="text-foreground-muted size-4 shrink-0" />}
					name={entry.name}
					meta={`${kind} · ${size}`}
				/>
			</RowButton>
			<DownloadButton path={entry.path} name={entry.name} kind="file" />
		</>
	);
}

/** A link or anything else that is not a file or a folder: listed, never opened or downloaded. */
function OtherRow({ entry }: { entry: WorkspaceEntry }) {
	const link = entry.kind === 'link';
	const Icon = link ? Link2Icon : FileQuestionIcon;
	const what = link ? 'Link' : entry.kind === 'other' ? 'Special file' : 'Its name';
	const where = canOpenName(entry.name) ? "can't be opened here" : "can't be opened here; it is in the folder's zip";
	return (
		<div className={ROW}>
			{SPACER}
			<RowText
				icon={<Icon aria-hidden className="text-foreground-muted size-4 shrink-0" />}
				name={entry.name}
				meta={`${what} · ${where}`}
			/>
		</div>
	);
}

function FolderRow({ entry }: { entry: WorkspaceEntry }) {
	const { folders, expanded, onToggle, onRetry, rowRef } = useFiles();
	const id = useId();
	const open = expanded.has(entry.path);
	const state = folders[entry.path];
	const Icon = open ? FolderOpenIcon : FolderIcon;
	return (
		<>
			<div className="flex min-w-0 items-center gap-1">
				<RowButton
					className={ROW}
					ref={rowRef(entry.path)}
					aria-expanded={open}
					aria-controls={open ? id : undefined}
					onClick={() => onToggle(entry.path)}
				>
					<ChevronRightIcon
						aria-hidden
						className={cn(
							'text-foreground-muted size-4 shrink-0 transition-transform duration-(--motion-fast) motion-reduce:transition-none',
							open && 'rotate-90'
						)}
					/>
					<RowText icon={<Icon aria-hidden className="text-foreground-muted size-4 shrink-0" />} name={entry.name} />
				</RowButton>
				<DownloadButton path={entry.path} name={entry.name} kind="zip" />
			</div>
			{open && (
				<div id={id} className="border-border-divider ms-4 border-s ps-1">
					{!state || state.status === 'loading' ? (
						<div className="py-1" data-testid="folder-loading">
							<p className="sr-only" role="status">
								Opening {entry.name}…
							</p>
							<div aria-hidden className="bg-surface-3 h-8 animate-pulse rounded-lg" />
						</div>
					) : state.status === 'failed' ? (
						<FolderProblem
							error={state.error}
							retrying={state.retrying}
							onRetry={() => onRetry(entry.path)}
							root={false}
						/>
					) : (
						<>
							{state.error ? (
								<FolderProblem
									error={state.error}
									retrying={state.refreshing}
									onRetry={() => onRetry(entry.path)}
									root={false}
								/>
							) : null}
							<Entries listing={state.listing} label={entry.name} />
						</>
					)}
				</div>
			)}
		</>
	);
}

function Entries({ listing, label, limit }: { listing: WorkspaceListing; label: string; limit?: number }) {
	if (!listing.entries.length) return <p className="text-dense text-foreground-muted px-2 py-1.5">Empty folder</p>;
	return (
		<ul className="flex flex-col" aria-label={label}>
			{listing.entries.slice(0, limit).map((entry) => (
				<li key={entry.path} className="min-w-0" data-testid="workspace-entry" data-kind={entry.kind}>
					{entry.kind === 'dir' && canOpenName(entry.name) ? (
						<FolderRow entry={entry} />
					) : (
						<div className="flex min-w-0 items-center gap-1">
							{entry.kind === 'file' && canOpenName(entry.name) ? (
								<FileRow entry={entry} />
							) : (
								<OtherRow entry={entry} />
							)}
						</div>
					)}
				</li>
			))}
			{listing.truncated && !(limit && limit < listing.entries.length) && (
				<li className="text-dense text-foreground-muted px-2 py-1.5" data-testid="workspace-more">
					More not shown. Download as a zip to get everything.
				</li>
			)}
		</ul>
	);
}

/**
 * Activity's Files section (docs/plans/chat-visibility.md, Phase 4): the chat's
 * workspace as a tree that lists a folder when it is opened. A file opens
 * read-only in the canvas (`onOpen`), or, over 10 MiB, is only downloaded;
 * a folder and the whole workspace download as a zip. Loading, empty, failed
 * and busy are shown in place (STA-1). `focusPath` is a row to bring into
 * view and focus once (coming back from the canvas); `onFocused` says it was.
 */
export function FilesList({
	folders,
	expanded,
	refreshing,
	focusPath = null,
	limit,
	onFocused,
	onToggle,
	onRetry,
	onRefresh,
	onOpen,
	onDownload
}: {
	folders: Record<string, FolderState>;
	expanded: ReadonlySet<string>;
	refreshing: boolean;
	focusPath?: string | null;
	/** Show this many of the root's entries, with Show more for the rest; all of them without it. */
	limit?: number;
	onFocused?: () => void;
	onToggle: (path: string) => void;
	onRetry: (path: string) => void;
	onRefresh: () => void;
	onOpen: (entry: WorkspaceEntry) => void;
	/** Settles once the download is saved or has failed (the caller says which). */
	onDownload: (path: string, kind: DownloadKind) => Promise<void>;
}) {
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const rows = useRef(new Map<string, HTMLElement>());
	const refs = useRef(new Map<string, (el: HTMLElement | null) => void>());
	const rowRef = (path: string) => {
		let ref = refs.current.get(path);
		if (!ref) {
			ref = (el: HTMLElement | null) => {
				if (el) rows.current.set(path, el);
				else rows.current.delete(path);
			};
			refs.current.set(path, ref);
		}
		return ref;
	};
	const download = (path: string, kind: DownloadKind) => {
		const key = `${kind}:${path}`;
		if (busy.has(key)) return;
		setBusy((prev) => new Set(prev).add(key));
		void onDownload(path, kind).finally(() =>
			setBusy((prev) => {
				const next = new Set(prev);
				next.delete(key);
				return next;
			})
		);
	};
	const root = folders[ROOT_PATH] ?? { status: 'loading' };
	const rootDone = root.status === 'done';
	// Opened again with a folder open past the first rows, it starts whole.
	const [all, setAll] = useState(
		() =>
			limit !== undefined &&
			root.status === 'done' &&
			root.listing.entries.slice(limit).some((e) => expanded.has(e.path))
	);
	const total = root.status === 'done' ? root.listing.entries.length : 0;
	const long = limit !== undefined && total > limit;
	// A row to come back to is never one of those left out.
	const hidden =
		long &&
		!all &&
		root.status === 'done' &&
		root.listing.entries.slice(limit).some((e) => focusPath === e.path || focusPath?.startsWith(`${e.path}/`));
	useEffect(() => {
		if (hidden) setAll(true);
	}, [hidden]);
	// Back from the canvas: the row of the file that was open, in view and focused, after the panel took focus.
	useEffect(() => {
		if (!focusPath || !rootDone || hidden) return;
		const timer = setTimeout(() => {
			const row = rows.current.get(focusPath);
			row?.scrollIntoView({ block: 'nearest' });
			row?.focus();
			onFocused?.();
		}, 0);
		return () => clearTimeout(timer);
	}, [focusPath, rootDone, hidden, onFocused]);

	if (root.status === 'loading')
		return (
			<div className="flex flex-col gap-2 py-2" data-testid="files-loading">
				<p className="text-dense text-foreground-muted px-1" role="status">
					Opening the sandbox. A stopped sandbox starts first, which can take a few seconds.
				</p>
				{['a', 'b', 'c', 'd'].map((k) => (
					<div key={k} aria-hidden className="bg-surface-3 h-9 animate-pulse rounded-lg" />
				))}
			</div>
		);
	if (root.status === 'failed')
		return (
			<div className="py-2">
				<FolderProblem error={root.error} retrying={root.retrying} onRetry={() => onRetry(ROOT_PATH)} root />
			</div>
		);
	const { listing } = root;
	const value: FilesActions = { folders, expanded, busy, onToggle, onRetry, onOpen, download, rowRef };
	const zipping = busy.has(`zip:${ROOT_PATH}`);
	return (
		<FilesContext.Provider value={value}>
			<div className="flex flex-col gap-2">
				<div className="flex min-w-0 items-center gap-1 ps-2">
					<span className="text-dense text-foreground-muted min-w-0 flex-1 truncate font-mono" title={listing.path}>
						{listing.path}
					</span>
					<Tip content="Refresh the files">
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label="Refresh the files"
							aria-busy={refreshing}
							disabled={refreshing}
							onClick={onRefresh}
						>
							<RotateCwIcon aria-hidden className={cn(refreshing && 'animate-spin motion-reduce:animate-none')} />
						</Button>
					</Tip>
					{listing.entries.length > 0 && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							aria-busy={zipping}
							disabled={zipping}
							onClick={() => download(ROOT_PATH, 'zip')}
						>
							{zipping ? (
								<Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
							) : (
								<FolderDownIcon aria-hidden />
							)}
							{zipping ? 'Downloading…' : 'Download as zip'}
						</Button>
					)}
				</div>
				{root.error ? (
					<FolderProblem error={root.error} retrying={root.refreshing} onRetry={() => onRetry(ROOT_PATH)} root />
				) : null}
				{listing.entries.length === 0 ? (
					<ListEmptyState
						title="The sandbox is empty"
						description="Files the model writes while it works in this chat show here."
					/>
				) : (
					<>
						<Entries listing={listing} label="Sandbox files" limit={long && !all ? limit : undefined} />
						{long && <ShowMore all={all} total={total} onToggle={() => setAll(!all)} />}
					</>
				)}
			</div>
		</FilesContext.Provider>
	);
}
