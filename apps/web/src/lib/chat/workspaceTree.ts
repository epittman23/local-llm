import { type CanvasDocument, documentKind } from './documents';

/**
 * A chat's workspace as the Files section shows it (docs/plans/chat-visibility.md,
 * Phase 4): one folder per listing, folders first. Pure: what the server sent
 * in, what the tab and the canvas need out. Names are free text from the
 * guest, read defensively and only ever shown as text.
 */

export type WorkspaceEntryKind = 'dir' | 'file' | 'link' | 'other';

export type WorkspaceEntry = {
	name: string;
	kind: WorkspaceEntryKind;
	/** Bytes; 0 when the server sent none. */
	size: number;
	/** Seconds since the epoch; 0 when the server sent none. */
	mtime: number;
	/** Where it is, as the next listing or the file route takes it. */
	path: string;
};

export type WorkspaceListing = {
	/** The folder listed, as the server names it ("/workspace/data"). */
	path: string;
	entries: WorkspaceEntry[];
	/** The server stopped at its cap: there is more than is listed. */
	truncated: boolean;
};

/** The largest file the canvas is asked to show; a larger one is offered as a download instead. */
export const VIEW_MAX_BYTES = 10 * 1024 * 1024;

/** The root's path, as the tree route takes it: the whole workspace. */
export const ROOT_PATH = '';

const KINDS = new Set<WorkspaceEntryKind>(['dir', 'file', 'link', 'other']);

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** A path inside `folder`: the server's own folder path and the entry's name, one slash between. */
export function childPath(folder: string, name: string): string {
	return `${folder.replace(/\/+$/, '')}/${name}`;
}

/** The last part of a path: what a file or folder is called. */
export function baseName(path: string): string {
	const parts = path.split('/').filter(Boolean);
	return parts.at(-1) ?? '';
}

const byName = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/**
 * A listing as the Files section reads it. A body that is not one, or an entry
 * without a usable name, is left out rather than shown wrong; an unknown kind
 * is `other`. Folders come first, then names, as the server sorts them, kept
 * here too so a listing is never shown in another order.
 */
export function parseWorkspaceListing(body: unknown, asked: string): WorkspaceListing {
	const b = (body ?? {}) as { path?: unknown; entries?: unknown; truncated?: unknown };
	const path = typeof b.path === 'string' && b.path ? b.path : asked || '/workspace';
	const entries: WorkspaceEntry[] = [];
	for (const raw of Array.isArray(b.entries) ? b.entries : []) {
		const e = (raw ?? {}) as { name?: unknown; kind?: unknown; size?: unknown; mtime?: unknown };
		if (typeof e.name !== 'string' || !e.name || e.name === '.' || e.name === '..' || e.name.includes('/')) continue;
		const kind = KINDS.has(e.kind as WorkspaceEntryKind) ? (e.kind as WorkspaceEntryKind) : 'other';
		entries.push({ name: e.name, kind, size: count(e.size), mtime: count(e.mtime), path: childPath(path, e.name) });
	}
	entries.sort((x, y) => Number(y.kind === 'dir') - Number(x.kind === 'dir') || byName(x.name, y.name));
	return { path, entries, truncated: b.truncated === true };
}

/**
 * Whether the app can name the entry in a request: the server refuses a path
 * holding a newline, and a name that was not UTF-8 is listed with U+FFFD in
 * place of its bytes, so it names nothing. Such an entry comes only in its
 * folder's zip.
 */
export const canOpenName = (name: string) => !/[\n\r\uFFFD]/.test(name);

/** Whether the canvas shows the entry: a file no larger than VIEW_MAX_BYTES. */
export const canView = (entry: WorkspaceEntry) =>
	entry.kind === 'file' && entry.size <= VIEW_MAX_BYTES && canOpenName(entry.name);

/** The canvas's address for a workspace file (`?canvas=ws:<path>`, CNV-7). */
export const WORKSPACE_ID_PREFIX = 'ws:';
export const workspaceCanvasId = (path: string) => `${WORKSPACE_ID_PREFIX}${path}`;
export const workspacePathOf = (id: string | null): string | null =>
	id?.startsWith(WORKSPACE_ID_PREFIX) && id.length > WORKSPACE_ID_PREFIX.length
		? id.slice(WORKSPACE_ID_PREFIX.length)
		: null;

/**
 * A workspace file as a canvas document: read-only, shown by its name's
 * extension. An SVG is shown as its source, never as a picture: its bytes are
 * the guest's, and a picture made from them in the browser would carry the
 * app's origin. An XHTML page is source too (the page route takes .html and .htm). `bytes` is the listing's size when the tree has it.
 */
export function workspaceDocument(chatId: string, path: string, bytes: number | null = null): CanvasDocument {
	const name = baseName(path) || path;
	const shape = documentKind({ name }, 'upload');
	const svg = shape.kind === 'image' && /\.svg$/i.test(name);
	// The page route takes .html and .htm only: an XHTML file is shown as its source.
	const xhtml = /\.xhtml$/i.test(name);
	const doc: CanvasDocument = {
		id: workspaceCanvasId(path),
		name,
		kind: svg || xhtml ? 'code' : shape.kind,
		bytes,
		messageId: '',
		source: { type: 'workspace', chatId, path }
	};
	const language = svg || xhtml ? 'xml' : shape.language;
	if (language) doc.language = language;
	return doc;
}

const RASTER: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp'
};

/** The media type an image file is shown as, from its extension; null for anything that is not a raster image. */
export function rasterType(name: string): string | null {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? (RASTER[name.slice(dot + 1).toLowerCase()] ?? null) : null;
}
