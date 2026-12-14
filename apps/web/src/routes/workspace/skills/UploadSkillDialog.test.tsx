import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewSkillUpload, type SkillUploadPreview, uploadSkills } from '@/lib/apis/skills';
import { useAuthStore } from '@/lib/stores/authStore';
import { UploadSkillDialog } from './UploadSkillDialog';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/apis/skills', () => ({ previewSkillUpload: vi.fn(), uploadSkills: vi.fn() }));

const skill = (id: string, o: Partial<SkillUploadPreview> = {}): SkillUploadPreview => ({
	id,
	name: id,
	description: '',
	files: 3,
	size: 2048,
	exists: false,
	can_replace: false,
	reason: null,
	...o
});

beforeEach(() => {
	useAuthStore.setState({ token: 't' } as never);
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const zip = new File(['z'], 'skills.zip');
const open = async (preview: SkillUploadPreview[]) => {
	vi.mocked(previewSkillUpload).mockResolvedValue({ skills: preview });
	const onDone = vi.fn();
	const onOpenChange = vi.fn();
	render(<UploadSkillDialog open onOpenChange={onOpenChange} onDone={onDone} />);
	fireEvent.change(screen.getByLabelText('Choose a .zip or .md file'), { target: { files: [zip] } });
	await screen.findByRole('list', { name: 'Skills in this upload' });
	return { onDone, onOpenChange };
};

describe('UploadSkillDialog', () => {
	it('states the limits and lists what the upload would create, with file counts and sizes', async () => {
		await open([skill('alpha'), skill('beta', { files: 1, size: 12595 })]);
		expect(screen.getByText(/500 files, 10 MiB a file and 50 MiB a skill/)).toBeInTheDocument();
		expect(previewSkillUpload).toHaveBeenCalledWith('t', [zip]);
		expect(screen.getByText('/alpha, 3 files, 2.0 KiB')).toBeInTheDocument();
		expect(screen.getByText('/beta, 1 file, 12.3 KiB')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Import 2 skills' })).toBeEnabled();
	});

	it('names a clash and sends the replace ids only for the ones set to Replace', async () => {
		vi.mocked(uploadSkills).mockResolvedValue({ created: ['new-one'], replaced: ['alpha'], skipped: ['beta'] });
		const { onDone, onOpenChange } = await open([
			skill('new-one'),
			skill('alpha', { exists: true, can_replace: true }),
			skill('beta', { exists: true, can_replace: true })
		]);
		expect(screen.getByText(/“alpha” already exists/)).toBeInTheDocument();
		// Cancel is the default: an existing skill is never replaced unless chosen.
		const alpha = screen.getByRole('radiogroup', { name: 'What to do with alpha' });
		expect(within(alpha).getByRole('radio', { name: 'Cancel' })).toBeChecked();
		fireEvent.click(within(alpha).getByRole('radio', { name: 'Replace' }));

		fireEvent.click(screen.getByRole('button', { name: 'Import 2 skills' }));
		await waitFor(() => expect(uploadSkills).toHaveBeenCalledWith('t', [zip], ['alpha']));
		expect(toast.success).toHaveBeenCalledWith('1 skill created, 1 skill replaced, 1 skill skipped.');
		expect(onDone).toHaveBeenCalled();
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('cancelling every clash leaves nothing to import', async () => {
		await open([skill('alpha', { exists: true, can_replace: true })]);
		expect(screen.getByRole('button', { name: 'Import skill' })).toBeDisabled();
	});

	it('shows the reason a skill cannot be replaced or imported, with no Replace', async () => {
		await open([
			skill('theirs', { exists: true, can_replace: false, reason: 'You cannot change this skill.' }),
			skill('clash', { reason: 'Its name is used by another skill.' }),
			skill('fine')
		]);
		expect(screen.getByText(/can't be replaced: You cannot change this skill\./)).toBeInTheDocument();
		expect(screen.getByText(/Can't be imported: Its name is used by another skill\./)).toBeInTheDocument();
		expect(screen.queryByRole('radio', { name: 'Replace' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Import skill' })).toBeEnabled();
	});

	it('shows a 400 from the preview in place, and from the import', async () => {
		vi.mocked(previewSkillUpload).mockRejectedValueOnce('skills.zip: not a zip file');
		render(<UploadSkillDialog open onOpenChange={vi.fn()} onDone={vi.fn()} />);
		fireEvent.change(screen.getByLabelText('Choose a .zip or .md file'), { target: { files: [zip] } });
		expect(await screen.findByRole('alert')).toHaveTextContent('skills.zip: not a zip file');
		expect(screen.getByRole('button', { name: 'Import skill' })).toBeDisabled();
		cleanup();

		vi.mocked(uploadSkills).mockRejectedValue('a/SKILL.md: bad frontmatter on line 2');
		const { onDone } = await open([skill('alpha')]);
		fireEvent.click(screen.getByRole('button', { name: 'Import skill' }));
		expect(await screen.findByRole('alert')).toHaveTextContent('a/SKILL.md: bad frontmatter on line 2');
		expect(onDone).not.toHaveBeenCalled();
	});

	it('takes a folder, keeping each file with its relative path', async () => {
		vi.mocked(previewSkillUpload).mockResolvedValue({ skills: [skill('alpha')] });
		render(<UploadSkillDialog open onOpenChange={vi.fn()} onDone={vi.fn()} />);
		const picked = new File(['x'], 'SKILL.md');
		fireEvent.change(screen.getByLabelText('Choose a folder'), { target: { files: [picked] } });
		await screen.findByRole('list', { name: 'Skills in this upload' });
		expect(previewSkillUpload).toHaveBeenCalledWith('t', [picked]);
		expect(screen.getByLabelText('Choose a folder')).toHaveAttribute('webkitdirectory');
	});

	it('keeps Import enabled when one new skill is refused, says so, and asks for no replace of it', async () => {
		vi.mocked(uploadSkills).mockResolvedValue({ created: ['fine'], replaced: [], skipped: ['clash'] });
		await open([skill('fine'), skill('clash', { reason: 'Its name is used by another skill.' })]);
		expect(screen.getByText("1 skill can't be imported and will be left out.")).toBeInTheDocument();
		expect(screen.getByText(/Its name is used by another skill\./)).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Import skill' }));
		await waitFor(() => expect(uploadSkills).toHaveBeenCalledWith('t', [zip], []));
		expect(toast.success).toHaveBeenCalledWith('1 skill created, 1 skill skipped.');
	});

	it('ignores a preview that arrives after the dialog was closed and reopened', async () => {
		let release: (v: { skills: SkillUploadPreview[] }) => void = () => {};
		vi.mocked(previewSkillUpload).mockReturnValue(new Promise((r) => (release = r)));
		const view = (isOpen: boolean) => <UploadSkillDialog open={isOpen} onOpenChange={vi.fn()} onDone={vi.fn()} />;
		const { rerender } = render(view(true));
		fireEvent.change(screen.getByLabelText('Choose a .zip or .md file'), { target: { files: [zip] } });
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		rerender(view(false));
		rerender(view(true));
		release({ skills: [skill('stale')] });
		await waitFor(() => expect(screen.getByRole('button', { name: 'Choose .zip or .md' })).toBeEnabled());
		expect(screen.queryByRole('list', { name: 'Skills in this upload' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Import skill' })).toBeDisabled();
	});

	it('disables Cancel, Close and the choosers while importing, and stays open until it settles', async () => {
		let release: (v: { created: string[]; replaced: string[]; skipped: string[] }) => void = () => {};
		vi.mocked(uploadSkills).mockReturnValue(new Promise((r) => (release = r)));
		const { onOpenChange } = await open([skill('alpha')]);
		fireEvent.click(screen.getByRole('button', { name: 'Import skill' }));
		const importing = await screen.findByRole('button', { name: 'Importing…' });
		expect(importing).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
		expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Choose .zip or .md' })).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Choose folder' })).toBeDisabled();
		fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
		expect(onOpenChange).not.toHaveBeenCalled();

		release({ created: ['alpha'], replaced: [], skipped: [] });
		await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
	});
});
