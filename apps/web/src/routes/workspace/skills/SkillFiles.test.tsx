import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
	addSkillFiles,
	deleteSkillFile,
	downloadSkillZip,
	getSkillFile,
	getSkillFiles,
	type SkillFileInfo
} from '@/lib/apis/skills';
import { useAuthStore } from '@/lib/stores/authStore';
import { formatSize, SkillFiles } from './SkillFiles';

const saved = vi.hoisted(() => vi.fn());
vi.mock('file-saver', () => ({ default: saved }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/apis/skills', () => ({
	getSkillFiles: vi.fn(),
	getSkillFile: vi.fn(),
	addSkillFiles: vi.fn(),
	deleteSkillFile: vi.fn(),
	downloadSkillZip: vi.fn()
}));

const file = (path: string, size = 100): SkillFileInfo => ({ path, size, sha256: 'x', updated_at: 1 });

beforeEach(() => {
	useAuthStore.setState({ token: 't', user: { id: 'u', role: 'user' } } as never);
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const renderFiles = (readOnly = false) =>
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<TooltipProvider>
				<SkillFiles id="review" readOnly={readOnly} />
			</TooltipProvider>
		</QueryClientProvider>
	);

describe('formatSize', () => {
	it('writes sizes with a binary unit and a space (WRD-5)', () => {
		expect(formatSize(12)).toBe('12 B');
		expect(formatSize(12595)).toBe('12.3 KiB');
		expect(formatSize(5 * 1024 * 1024)).toBe('5.0 MiB');
	});
});

describe('SkillFiles', () => {
	it('lists files in path order with their sizes', async () => {
		vi.mocked(getSkillFiles).mockResolvedValue([file('scripts/b.py', 2048), file('a.md', 12595)]);
		renderFiles();
		const items = await screen.findAllByRole('listitem');
		expect(items.map((li) => li.textContent)).toEqual([
			expect.stringContaining('a.md12.3 KiB'),
			expect.stringContaining('scripts/b.py2.0 KiB')
		]);
		expect(getSkillFiles).toHaveBeenCalledWith('t', 'review');
	});

	it('says what belongs here when empty, and Add files sends the picked files', async () => {
		vi.mocked(getSkillFiles).mockResolvedValue([]);
		vi.mocked(addSkillFiles).mockResolvedValue([file('notes.txt')]);
		renderFiles();
		expect(await screen.findByText(/belong here/)).toBeInTheDocument();
		expect(screen.getByText(/10 MiB a file/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Add files' })).toBeInTheDocument();

		const picked = new File(['hi'], 'notes.txt');
		fireEvent.change(screen.getByLabelText('Choose files to add'), { target: { files: [picked] } });
		await waitFor(() => expect(addSkillFiles).toHaveBeenCalledWith('t', 'review', [picked]));
		expect(await screen.findByText('notes.txt')).toBeInTheDocument();
	});

	it('asks before deleting a file, and Cancel keeps it', async () => {
		vi.mocked(getSkillFiles).mockResolvedValue([file('a.md')]);
		vi.mocked(deleteSkillFile).mockResolvedValue(true);
		renderFiles();
		fireEvent.click(await screen.findByRole('button', { name: 'Delete a.md' }));
		const ask = await screen.findByRole('alertdialog');
		expect(ask).toHaveTextContent('Delete “a.md”?');
		fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(deleteSkillFile).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Delete a.md' }));
		fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete file' }));
		await waitFor(() => expect(deleteSkillFile).toHaveBeenCalledWith('t', 'review', 'a.md'));
		await waitFor(() => expect(screen.queryByText('a.md')).toBeNull());
	});

	it('shows a failed load in place with Try again (STA-4)', async () => {
		vi.mocked(getSkillFiles)
			.mockRejectedValueOnce('Database is locked')
			.mockResolvedValue([file('a.md')]);
		renderFiles();
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the files");
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('a.md')).toBeInTheDocument();
	});

	it('gives a read-only user the list and downloads, not Add or Delete', async () => {
		vi.mocked(getSkillFiles).mockResolvedValue([file('a.md')]);
		vi.mocked(getSkillFile).mockResolvedValue(new Blob(['x']));
		vi.mocked(downloadSkillZip).mockResolvedValue(new Blob(['z']));
		renderFiles(true);
		await screen.findByText('a.md');
		expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Delete a.md' })).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Download a.md' }));
		await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.any(Blob), 'a.md'));
		fireEvent.click(screen.getByRole('button', { name: 'Download as zip' }));
		await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.any(Blob), 'review.zip'));
	});

	it('opens a small text file read-only, and offers no view of a binary or large one', async () => {
		vi.mocked(getSkillFiles).mockResolvedValue([file('a.md'), file('logo.png'), file('big.txt', 2 * 1024 * 1024)]);
		vi.mocked(getSkillFile).mockResolvedValue(new Blob(['# Hello']));
		renderFiles();
		await screen.findByText('a.md');
		expect(screen.getAllByRole('button', { name: /^View / })).toHaveLength(1);
		fireEvent.click(screen.getByRole('button', { name: 'View a.md' }));
		const text = await screen.findByLabelText('Contents of a.md');
		await waitFor(() => expect(text).toHaveValue('# Hello'));
		expect(text).toHaveAttribute('readonly');
	});
});
