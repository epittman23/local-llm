import { cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import saveAs from 'file-saver';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceRequestError } from '@/lib/apis/sandbox';
import { workspaceDocument } from '@/lib/chat/workspaceTree';
import { useAuthStore } from '@/lib/stores/authStore';
import { CanvasPanel } from './CanvasPanel';
import { renderWithRouter } from './testing';
import { type CanvasState, useCanvas } from './useCanvas';

// A file of the chat's workspace in the canvas (docs/plans/chat-visibility.md, Phase 4): read-only, read from the
// workspace routes, with Back to files.

const api = vi.hoisted(() => ({
	text: vi.fn(),
	blob: vi.fn(),
	html: vi.fn(),
	outputText: vi.fn(),
	outputHtml: vi.fn()
}));
vi.mock('@/lib/apis/sandbox', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/apis/sandbox')>()),
	getWorkspaceFileText: api.text,
	getWorkspaceFileBlob: api.blob,
	getWorkspaceHtml: api.html,
	getSandboxOutputText: api.outputText,
	getSandboxOutputHtml: api.outputHtml
}));
vi.mock('file-saver', () => ({ default: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const state = (path: string, over: Partial<CanvasState> = {}): CanvasState => {
	const doc = workspaceDocument('c1', path);
	return { documents: [], openId: doc.id, doc, gone: false, open: vi.fn(), close: vi.fn(), ...over };
};

beforeEach(() => {
	useAuthStore.setState({ token: 'tok' });
	for (const fn of Object.values(api)) fn.mockReset();
	api.text.mockResolvedValue({ text: 'print("fit")', truncated: false });
	api.html.mockResolvedValue('<p>workspace page</p>');
	api.blob.mockResolvedValue(new Blob(['bytes']));
	vi.mocked(saveAs).mockReset();
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('useCanvas with a workspace file', () => {
	const wrap =
		(url: string) =>
		({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>;

	it('opens ?canvas=ws:<path> as a workspace document of the saved chat, with the size the tree listed', () => {
		const sizeOf = vi.fn(() => 2048);
		const { result } = renderHook(() => useCanvas([], false, { chatId: 'c1', sizeOf }), {
			wrapper: wrap('/c/c1?canvas=ws:/workspace/data/survey.csv')
		});
		expect(result.current.doc).toMatchObject({
			id: 'ws:/workspace/data/survey.csv',
			name: 'survey.csv',
			kind: 'csv',
			bytes: 2048,
			source: { type: 'workspace', chatId: 'c1', path: '/workspace/data/survey.csv' }
		});
		expect(sizeOf).toHaveBeenCalledWith('/workspace/data/survey.csv');
		expect(result.current.gone).toBe(false);
	});

	it('has no such document without a saved chat', () => {
		const { result } = renderHook(() => useCanvas([], false, { chatId: null, sizeOf: () => null }), {
			wrapper: wrap('/?canvas=ws:/workspace/a.py')
		});
		expect(result.current.doc).toBeNull();
		expect(result.current.gone).toBe(true);
	});
});

describe('CanvasPanel with a workspace file', () => {
	it('shows its source read-only, says where it is from, and goes back to the files', async () => {
		const back = vi.fn();
		renderWithRouter(<CanvasPanel canvas={state('/workspace/fit.py')} onBackToFiles={back} />);
		const region = screen.getByRole('complementary', { name: 'Canvas' });
		expect(within(region).getByRole('heading', { name: 'fit.py Python, from the workspace' })).toBeInTheDocument();
		expect(await screen.findByText(/print/)).toBeInTheDocument();
		expect(api.text).toHaveBeenCalledWith('tok', 'c1', '/workspace/fit.py', 256 * 1024, expect.any(AbortSignal));
		expect(api.outputText).not.toHaveBeenCalled();
		// Read-only: no editing, no versions, no saving to the workspace.
		expect(screen.queryByRole('button', { name: 'Edit document' })).toBeNull();
		const bar = screen.getByTestId('canvas-workspace-bar');
		expect(bar).toHaveTextContent('/workspace/fit.py');
		fireEvent.click(within(bar).getByRole('button', { name: 'Back to files' }));
		expect(back).toHaveBeenCalled();
	});

	it('copies and downloads it from the workspace', async () => {
		const write = vi.fn(async () => undefined);
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } });
		renderWithRouter(<CanvasPanel canvas={state('/workspace/fit.py')} onBackToFiles={vi.fn()} />);
		await screen.findByText(/print/);
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Copy' }), { button: 0, pointerType: 'mouse' });
		let menu = await screen.findByRole('menu');
		expect(within(menu).queryByRole('menuitem', { name: 'Save to workspace' })).toBeNull();
		fireEvent.click(within(menu).getByRole('menuitem', { name: 'Copy' }));
		await waitFor(() => expect(write).toHaveBeenCalledWith('print("fit")'));
		fireEvent.pointerDown(screen.getByRole('button', { name: 'Copy' }), { button: 0, pointerType: 'mouse' });
		menu = await screen.findByRole('menu');
		fireEvent.click(within(menu).getByRole('menuitem', { name: 'Download' }));
		await waitFor(() => expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), 'fit.py'));
		expect(api.blob).toHaveBeenCalledWith('tok', 'c1', '/workspace/fit.py');
	});

	it('shows a page in the sandboxed frame from the workspace page route', async () => {
		renderWithRouter(<CanvasPanel canvas={state('/workspace/report.html')} onBackToFiles={vi.fn()} />);
		const frame = await screen.findByTitle('Preview of report.html');
		expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
		expect(frame.getAttribute('srcdoc')).toContain('workspace page');
		expect(api.html).toHaveBeenCalledWith('tok', 'c1', '/workspace/report.html', expect.any(AbortSignal));
		expect(api.outputHtml).not.toHaveBeenCalled();
	});

	it('says a page too large to show to download it, and never that it is too large to edit', async () => {
		api.html.mockRejectedValue(new WorkspaceRequestError(413, 'Over 5 MiB'));
		const doc = workspaceDocument('c1', '/workspace/big.html', 400 * 1024);
		renderWithRouter(
			<CanvasPanel
				canvas={{ documents: [], openId: doc.id, doc, gone: false, open: vi.fn(), close: vi.fn() }}
				onBackToFiles={vi.fn()}
			/>
		);
		expect(await screen.findByText('Too large to show here; download it instead.')).toBeInTheDocument();
		expect(screen.queryByText(/Too large to edit/)).toBeNull();
	});

	it('shows an image from its bytes, and a PDF as a download', async () => {
		const made = vi.fn(() => 'blob:img');
		vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL: made, revokeObjectURL: vi.fn() }));
		renderWithRouter(<CanvasPanel canvas={state('/workspace/plot.png')} onBackToFiles={vi.fn()} />);
		expect(await screen.findByRole('img', { name: 'plot.png' })).toHaveAttribute('src', 'blob:img');
		expect(made).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/png' }));
		cleanup();
		vi.unstubAllGlobals();
		renderWithRouter(<CanvasPanel canvas={state('/workspace/paper.pdf')} onBackToFiles={vi.fn()} />);
		const download = await screen.findByRole('button', { name: 'Download paper.pdf' });
		fireEvent.click(download);
		await waitFor(() => expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), 'paper.pdf'));
	});

	it('shows an SVG as its source', async () => {
		api.text.mockResolvedValue({ text: '<svg><script>x</script></svg>', truncated: false });
		renderWithRouter(<CanvasPanel canvas={state('/workspace/chart.svg')} onBackToFiles={vi.fn()} />);
		expect((await screen.findAllByText(/script/)).length).toBeGreaterThan(0);
		expect(document.querySelector('img, iframe')).toBeNull();
	});
});
