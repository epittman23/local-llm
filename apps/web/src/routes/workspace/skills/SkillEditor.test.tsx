import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { AccessGrant } from '@/lib/access/accessGrants';
import { getSkillFiles, updateSkillAccessGrants } from '@/lib/apis/skills';
import { useAuthStore } from '@/lib/stores/authStore';
import { SkillEditor, size } from './SkillEditor';
import type { SkillDraft } from './skillTypes';

// The install's account count, for useSingleUser (S4-D1): two unless a test says one.
const accounts = vi.hoisted(() => ({ total: 2 }));
vi.mock('@/lib/apis/users', () => ({ searchUsers: vi.fn(async () => ({ total: accounts.total })) }));

vi.mock('@/lib/apis/skills', () => ({ updateSkillAccessGrants: vi.fn(), getSkillFiles: vi.fn(async () => []) }));

// The access dialog, reduced to what the editor gives it and what it sends back.
const accessDialog = vi.hoisted(() => ({ send: [] as AccessGrant[] }));
vi.mock('@/components/common/AccessControlModal', () => ({
	AccessControlModal: ({
		accessGrants,
		onChange
	}: {
		accessGrants: AccessGrant[];
		onChange: (grants: AccessGrant[]) => Promise<void>;
	}) => (
		<div>
			<output data-testid="shown-grants">{accessGrants.map((g) => g.principal_id).join(',')}</output>
			<button type="button" onClick={() => void onChange(accessDialog.send)}>
				Send grants
			</button>
		</div>
	)
}));

beforeEach(() => {
	useAuthStore.setState({
		token: 't',
		user: { id: 'u', email: 'e', name: 'n', role: 'user', profile_image_url: '' }
	} as never);
});
afterEach(() => vi.clearAllMocks());

const renderEditor = (props: Parameters<typeof SkillEditor>[0]) =>
	render(
		<QueryClientProvider client={new QueryClient()}>
			<TooltipProvider>
				<RouterProvider router={createMemoryRouter([{ path: '*', element: <SkillEditor {...props} /> }])} />
			</TooltipProvider>
		</QueryClientProvider>
	);

describe('SkillEditor', () => {
	it('saves a disabled, tagged skill without sending its enabled state or tags, so neither is overwritten (#227, #527)', async () => {
		const skill: SkillDraft = {
			id: 'review',
			name: 'Review',
			description: 'd',
			content: 'old',
			is_active: false,
			meta: { tags: ['imported'] },
			access_grants: []
		};
		const onSubmit = vi.fn(async (_: SkillDraft) => {});
		renderEditor({ skill, edit: true, onSubmit });

		fireEvent.change(screen.getByLabelText('Skill instructions'), { target: { value: 'new' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

		await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
		const sent = onSubmit.mock.calls[0]?.[0];
		expect(sent).toMatchObject({ id: 'review', content: 'new' });
		expect(sent).not.toHaveProperty('is_active');
		expect(sent).not.toHaveProperty('meta');
	});

	it('creates a new skill active and untagged', async () => {
		const onSubmit = vi.fn(async (_: SkillDraft) => {});
		renderEditor({ skill: null, onSubmit });

		fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'My Skill' } });
		fireEvent.change(screen.getByLabelText('Skill instructions'), { target: { value: 'body' } });
		fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));

		await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
		expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ id: 'my-skill', is_active: true, meta: { tags: [] } });
	});

	it('creates a clone of a disabled skill active, as a new skill', async () => {
		const skill: SkillDraft = {
			id: 'review-clone',
			name: 'Review (Clone)',
			description: 'd',
			content: 'body',
			is_active: false,
			meta: { tags: ['imported'] },
			access_grants: []
		};
		const onSubmit = vi.fn(async (_: SkillDraft) => {});
		renderEditor({ skill, clone: true, onSubmit });

		fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));

		await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
		expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ id: 'review-clone', is_active: true, meta: { tags: [] } });
	});
});

const DROPPED = 'Some access settings were not saved: you are not allowed to share this way.';

describe('SkillEditor access dialog (#676)', () => {
	const grant = (principal_id: string): AccessGrant => ({ principal_type: 'user', principal_id, permission: 'read' });
	const skill: SkillDraft = {
		id: 'review',
		name: 'Review',
		description: 'd',
		content: 'body',
		is_active: true,
		meta: { tags: [] },
		access_grants: []
	};
	const shown = () => screen.getByTestId('shown-grants').textContent;
	const send = (grants: AccessGrant[]) => {
		accessDialog.send = grants;
		fireEvent.click(screen.getByText('Send grants'));
	};

	it('shows the grants the server stored, and warns when it dropped some', async () => {
		vi.mocked(updateSkillAccessGrants).mockResolvedValue({ id: 'review', access_grants: [grant('a')] });
		const warning = vi.spyOn(toast, 'warning');
		const success = vi.spyOn(toast, 'success');
		renderEditor({ skill, edit: true, onSubmit: vi.fn() });

		send([grant('a'), grant('*')]);

		await waitFor(() => expect(warning).toHaveBeenCalledWith(DROPPED));
		expect(shown()).toBe('a');
		expect(success).not.toHaveBeenCalled();
		expect(updateSkillAccessGrants).toHaveBeenCalledWith('t', 'review', [grant('a'), grant('*')]);
	});

	it('puts the previous grants back when the save fails, and says why', async () => {
		vi.mocked(updateSkillAccessGrants).mockRejectedValue('Not allowed');
		const error = vi.spyOn(toast, 'error');
		renderEditor({ skill, edit: true, onSubmit: vi.fn() });

		send([grant('a')]);

		await waitFor(() => expect(error).toHaveBeenCalledWith('Not allowed'));
		expect(shown()).toBe('');
	});

	it('only keeps the grants of a skill not yet created, to send with it', async () => {
		const success = vi.spyOn(toast, 'success');
		const onSubmit = vi.fn(async (_: SkillDraft) => {});
		renderEditor({ skill: null, onSubmit });

		send([grant('a')]);
		await waitFor(() => expect(shown()).toBe('a'));
		fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'New' } });
		fireEvent.change(screen.getByLabelText('Skill instructions'), { target: { value: 'body' } });
		fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));

		await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
		expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ access_grants: [grant('a')] });
		expect(updateSkillAccessGrants).not.toHaveBeenCalled();
		expect(success).not.toHaveBeenCalled();
	});
});

describe('SkillEditor fields (#1057, #983)', () => {
	const skill: SkillDraft = {
		id: 'review',
		name: 'Review',
		description: 'Reviews code',
		content: 'Read the diff.',
		is_active: true,
		meta: { tags: [] },
		access_grants: []
	};

	it('labels every field visibly, the instructions included, on the shared input', () => {
		renderEditor({ skill: null, onSubmit: vi.fn() });
		expect(screen.getByLabelText('Skill name')).toHaveAttribute('data-slot', 'textarea'); // wraps a long name (#958)
		expect(screen.getByLabelText('Skill ID')).toHaveAttribute('placeholder', 'e.g. code-review-guidelines');
		expect(screen.getByLabelText('Skill description')).not.toBeRequired();
		expect(screen.getByText('Skill instructions').tagName).toBe('LABEL');
		expect(screen.getByLabelText('Skill instructions').tagName).toBe('TEXTAREA');
	});

	it('read-only, keeps the labels as text over disabled fields and the instructions as text', () => {
		renderEditor({ skill, edit: true, disabled: true, onSubmit: vi.fn() });
		expect(screen.getByLabelText('Skill name')).toBeDisabled();
		expect(screen.getByLabelText('Skill description')).toBeDisabled();
		expect(screen.queryByLabelText('Skill instructions')).toBeNull();
		expect(screen.getByText('Skill instructions')).toBeInTheDocument();
		expect(screen.getByText('Read the diff.')).toBeInTheDocument();
		expect(screen.queryByLabelText('Skill ID')).toBeNull();
	});
});

describe('SkillEditor saves on request (#905, #1011, FRM-3)', () => {
	const skill: SkillDraft = {
		id: 'review',
		name: 'Review',
		description: 'd',
		content: 'body',
		is_active: true,
		meta: { tags: [] },
		access_grants: []
	};
	const routed = (props: Parameters<typeof SkillEditor>[0]) => {
		const router = createMemoryRouter(
			[
				{ path: '/workspace/skills', element: <p>Skills list</p> },
				{ path: '/workspace/skills/edit', element: <SkillEditor {...props} /> }
			],
			{ initialEntries: ['/workspace/skills', '/workspace/skills/edit'], initialIndex: 1 }
		);
		render(
			<QueryClientProvider client={new QueryClient()}>
				<TooltipProvider>
					<RouterProvider router={router} />
				</TooltipProvider>
			</QueryClientProvider>
		);
		return router;
	};

	it('says whether the form matches what is stored, and Discard puts it back', () => {
		renderEditor({ skill, edit: true, onSubmit: vi.fn() });
		expect(screen.getByText('All changes saved')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
		fireEvent.change(screen.getByLabelText('Skill instructions'), { target: { value: 'changed' } });
		expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
		expect(screen.getByLabelText('Skill instructions')).toHaveValue('body');
		expect(screen.getByText('All changes saved')).toBeInTheDocument();
	});

	it('asks before Back loses unsaved changes, and stays when told to', async () => {
		const router = routed({ skill, edit: true, onSubmit: vi.fn() });
		fireEvent.change(screen.getByLabelText('Skill instructions'), { target: { value: 'changed' } });
		fireEvent.click(screen.getByRole('button', { name: 'Back' }));
		expect(await screen.findByRole('alertdialog', { name: 'Discard changes?' })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(router.state.location.pathname).toBe('/workspace/skills/edit');
		fireEvent.click(screen.getByRole('button', { name: 'Back' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
		expect(await screen.findByText('Skills list')).toBeInTheDocument();
	});

	it('returns to the list once created, without asking', async () => {
		routed({ skill: null, onSubmit: vi.fn(async () => {}) });
		fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'New' } });
		fireEvent.change(screen.getByLabelText('Skill instructions'), { target: { value: 'body' } });
		fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));
		expect(await screen.findByText('Skills list')).toBeInTheDocument();
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('counts a clone as unsaved, and keeps a failed save’s reason above the footer', async () => {
		renderEditor({ skill, clone: true, onSubmit: vi.fn().mockRejectedValue('Uh-oh! This id is already registered.') });
		expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'This ID is already used by another skill. Choose another.'
		);
		expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
	});
});

describe('SkillEditor with one account (#1013, S4-D1) and its description (#958)', () => {
	afterEach(() => {
		accounts.total = 2;
	});
	it('hides Access while the install has one account, and keeps Read Only', async () => {
		accounts.total = 1;
		const skill: SkillDraft = { id: 's', name: 'S', description: 'd', content: 'c', access_grants: [] };
		renderEditor({ skill, edit: true, onSubmit: vi.fn() });
		await screen.findByLabelText('Skill name');
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Access' })).toBeNull());
		cleanup();
		renderEditor({ skill, edit: true, disabled: true, onSubmit: vi.fn() });
		expect(screen.getByText('Read Only')).toBeInTheDocument();
	});
	it('shows Access with a second account; the description is a growing two-line field', async () => {
		renderEditor({ skill: null, onSubmit: vi.fn() });
		expect(await screen.findByRole('button', { name: 'Access' })).toBeInTheDocument();
		expect(screen.getByLabelText('Skill description').tagName).toBe('TEXTAREA');
		expect(screen.getByLabelText('Skill description')).toHaveAttribute('rows', '2');
	});
});

describe('SkillEditor instructions (#1094)', () => {
	it('says what the instructions are for, and their size in characters and tokens', () => {
		renderEditor({ skill: null, onSubmit: vi.fn() });
		const field = screen.getByLabelText('Skill instructions');
		expect(field).not.toHaveClass('font-mono');
		expect(field).toHaveClass('text-reading');
		fireEvent.change(field, { target: { value: 'x'.repeat(1001) } });
		const help = screen.getByText(/Shown to the model when this skill is on\. Markdown\./);
		expect(help).toHaveTextContent('1,001 characters, about 251 tokens.');
		expect(field).toHaveAttribute('aria-describedby', help.id);
	});

	it('previews the instructions as rendered Markdown, and goes back to writing', () => {
		renderEditor({ skill: null, onSubmit: vi.fn() });
		fireEvent.change(screen.getByLabelText('Skill instructions'), {
			target: { value: '# Steps\n\n- **Read** the diff' }
		});
		fireEvent.click(screen.getByRole('radio', { name: 'Preview' }));
		const preview = screen.getByTestId('skill-preview');
		expect(preview.querySelector('li')).toHaveTextContent('Read the diff');
		expect(preview.querySelector('strong')).toHaveTextContent('Read');
		expect(preview.querySelector('.rich-text')).toHaveClass('text-reading');
		fireEvent.click(screen.getByRole('radio', { name: 'Write' }));
		expect(screen.getByLabelText('Skill instructions')).toHaveValue('# Steps\n\n- **Read** the diff');
	});

	it('says there is nothing to preview yet, and sends an empty draft back to Write on save', async () => {
		const onSubmit = vi.fn();
		renderEditor({ skill: null, onSubmit });
		fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'New' } });
		fireEvent.click(screen.getByRole('radio', { name: 'Preview' }));
		expect(screen.getByText('Nothing to preview yet. Write the instructions first.')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));
		const instructions = screen.getByLabelText('Skill instructions');
		expect(instructions).toHaveAttribute('aria-invalid', 'true');
		expect(instructions).toHaveAccessibleDescription(
			'Write the instructions: the model reads them when this skill is on.'
		);
		await waitFor(() => expect(document.activeElement).toBe(instructions));
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it('checks the name and ID under themselves, never with a browser bubble (#1010, FRM-2)', () => {
		const onSubmit = vi.fn();
		renderEditor({ skill: null, onSubmit });
		const name = screen.getByLabelText('Skill name');
		expect(name.closest('form')).toHaveAttribute('novalidate');
		fireEvent.change(screen.getByLabelText('Skill instructions'), { target: { value: 'Read the diff.' } });
		fireEvent.submit(name.closest('form') as HTMLFormElement);
		expect(name).toHaveAccessibleDescription('Enter a name for this skill.');
		expect(screen.getByLabelText('Skill ID')).toHaveAccessibleDescription(
			'Enter an ID: it names the skill in the API.'
		);
		expect(document.activeElement).toBe(name);
		expect(onSubmit).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
		expect(name).not.toHaveAttribute('aria-invalid');
	});

	it('lists the files of a saved skill, and says files can be added after saving for a new one', async () => {
		vi.mocked(getSkillFiles).mockResolvedValueOnce([
			{ path: 'scripts/run.py', size: 12595, sha256: 'x', updated_at: 1 }
		]);
		const draft: SkillDraft = { id: 'review', name: 'Review', description: '', content: 'c', access_grants: [] };
		const first = renderEditor({ skill: draft, edit: true, onSubmit: vi.fn() });
		expect(await screen.findByText('scripts/run.py')).toBeInTheDocument();
		expect(screen.getByText('12.3 KiB')).toBeInTheDocument();
		first.unmount();

		renderEditor({ skill: null, onSubmit: vi.fn() });
		expect(screen.getByText(/can be added after the skill is saved/)).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();
	});

	it('counts one character in the singular', () => {
		expect(size('a')).toBe('1 character, about 1 token.');
	});
});

describe('the save bar on a phone (FRM-3, LAY-4)', () => {
	it('stays at the foot of the scrolling form, so Save is always in view', () => {
		renderEditor({ skill: null, onSubmit: vi.fn() });
		const bar = screen.getByRole('button', { name: 'Create skill' }).closest('[data-slot="save-bar"]');
		expect(bar).toHaveClass('max-sm:sticky', 'max-sm:bottom-0', 'max-sm:bg-page');
	});
});
