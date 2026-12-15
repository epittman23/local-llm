import { describe, expect, it } from 'vitest';
import {
	baseName,
	canOpenName,
	canView,
	childPath,
	parseWorkspaceListing,
	rasterType,
	VIEW_MAX_BYTES,
	workspaceCanvasId,
	workspaceDocument,
	workspacePathOf
} from './workspaceTree';

describe('parseWorkspaceListing', () => {
	it('reads the entries with their paths, folders first and then by name', () => {
		const listing = parseWorkspaceListing(
			{
				path: '/workspace/data',
				entries: [
					{ name: 'b.csv', kind: 'file', size: 2048, mtime: 1_765_000_000 },
					{ name: 'raw', kind: 'dir', size: 4096, mtime: 1_765_000_001 },
					{ name: 'a.py', kind: 'file', size: 10, mtime: 1_765_000_002 },
					{ name: 'latest', kind: 'link', size: 0, mtime: 0 }
				],
				truncated: true
			},
			'/workspace/data'
		);
		expect(listing.path).toBe('/workspace/data');
		expect(listing.truncated).toBe(true);
		expect(listing.entries.map((e) => [e.name, e.kind, e.path])).toEqual([
			['raw', 'dir', '/workspace/data/raw'],
			['a.py', 'file', '/workspace/data/a.py'],
			['b.csv', 'file', '/workspace/data/b.csv'],
			['latest', 'link', '/workspace/data/latest']
		]);
		expect(listing.entries[2]).toMatchObject({ size: 2048, mtime: 1_765_000_000 });
	});

	it('leaves out what is not an entry, reads an unknown kind as other and a missing size as 0', () => {
		const listing = parseWorkspaceListing(
			{
				path: '/workspace',
				entries: [
					null,
					{ kind: 'file' },
					{ name: '', kind: 'file' },
					{ name: '..', kind: 'dir' },
					{ name: 'a/b', kind: 'file' },
					{ name: 'fifo', kind: 'pipe', size: -3, mtime: 'x' }
				]
			},
			''
		);
		expect(listing.entries).toEqual([{ name: 'fifo', kind: 'other', size: 0, mtime: 0, path: '/workspace/fifo' }]);
		expect(listing.truncated).toBe(false);
	});

	it('falls back to the folder asked for, or the root, when the body names none', () => {
		expect(parseWorkspaceListing(null, '/workspace/x').path).toBe('/workspace/x');
		expect(parseWorkspaceListing({ entries: 'no' }, '')).toEqual({ path: '/workspace', entries: [], truncated: false });
	});
});

describe('paths', () => {
	it('joins a folder and a name with one slash, and names the last part', () => {
		expect(childPath('/workspace/', 'a')).toBe('/workspace/a');
		expect(childPath('/workspace/data', 'b c.txt')).toBe('/workspace/data/b c.txt');
		expect(baseName('/workspace/data/b c.txt')).toBe('b c.txt');
		expect(baseName('/workspace/data/')).toBe('data');
		expect(baseName('')).toBe('');
	});

	it('round-trips a path through the canvas address, and reads nothing else as one', () => {
		const at = workspaceCanvasId('/workspace/a b/c.py');
		expect(at).toBe('ws:/workspace/a b/c.py');
		expect(workspacePathOf(at)).toBe('/workspace/a b/c.py');
		expect(workspacePathOf('ws:')).toBeNull();
		expect(workspacePathOf('file:00000000-0000-4000-8000-000000000001')).toBeNull();
		expect(workspacePathOf(null)).toBeNull();
	});
});

describe('canView', () => {
	const entry = (kind: 'file' | 'dir' | 'link', size: number) => ({ name: 'x', kind, size, mtime: 0, path: '/w/x' });
	it('views a file up to 10 MiB, and nothing else', () => {
		expect(canView(entry('file', VIEW_MAX_BYTES))).toBe(true);
		expect(canView(entry('file', VIEW_MAX_BYTES + 1))).toBe(false);
		expect(canView(entry('dir', 0))).toBe(false);
		expect(canView(entry('link', 0))).toBe(false);
	});

	it('opens no name the server cannot be asked for: a newline in it, or bytes that were not UTF-8', () => {
		expect(canOpenName('report.txt')).toBe(true);
		expect(canOpenName('odd\nname.txt')).toBe(false);
		expect(canOpenName('caf\uFFFD.txt')).toBe(false);
		expect(canView({ ...entry('file', 3), name: 'odd\nname.txt' })).toBe(false);
	});
});

describe('workspaceDocument', () => {
	it('is a read-only document of the workspace, shown by its extension', () => {
		expect(workspaceDocument('c1', '/workspace/fit.py', 120)).toEqual({
			id: 'ws:/workspace/fit.py',
			name: 'fit.py',
			kind: 'code',
			language: 'python',
			bytes: 120,
			messageId: '',
			source: { type: 'workspace', chatId: 'c1', path: '/workspace/fit.py' }
		});
		expect(workspaceDocument('c1', '/workspace/plot.png').kind).toBe('image');
		expect(workspaceDocument('c1', '/workspace/report.html').kind).toBe('html');
		expect(workspaceDocument('c1', '/workspace/paper.pdf').kind).toBe('pdf');
		expect(workspaceDocument('c1', '/workspace/data.csv').kind).toBe('csv');
		expect(workspaceDocument('c1', '/workspace/model.bin')).toMatchObject({ kind: 'download', bytes: null });
	});

	it('shows an SVG and an XHTML page as their source, never as a picture or a frame', () => {
		expect(workspaceDocument('c1', '/workspace/chart.svg')).toMatchObject({ kind: 'code', language: 'xml' });
		expect(workspaceDocument('c1', '/workspace/page.xhtml')).toMatchObject({ kind: 'code', language: 'xml' });
	});

	it('types only raster images for showing', () => {
		expect(rasterType('a.PNG')).toBe('image/png');
		expect(rasterType('a.jpeg')).toBe('image/jpeg');
		expect(rasterType('a.svg')).toBeNull();
		expect(rasterType('png')).toBeNull();
	});
});
