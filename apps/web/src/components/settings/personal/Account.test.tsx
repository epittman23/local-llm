import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auths from '@/lib/apis/auths';
import * as users from '@/lib/apis/users';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import Account from './Account';

vi.mock('@/lib/apis/auths', async (original) => ({
	...(await original<typeof import('@/lib/apis/auths')>()),
	getSessionUser: vi.fn(),
	updateUserProfile: vi.fn(),
	updateUserPassword: vi.fn(),
	getAPIKey: vi.fn(),
	createAPIKey: vi.fn()
}));
vi.mock('@/lib/apis/users', async (original) => ({
	...(await original<typeof import('@/lib/apis/users')>()),
	getUserVariables: vi.fn(),
	updateUserVariables: vi.fn()
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/session', async (original) => ({
	...(await original<typeof import('@/lib/auth/session')>()),
	signOut: vi.fn()
}));
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));

const sessionUser = {
	id: 'u1',
	name: 'Ann',
	profile_image_url: 'data:image/png;base64,AAAA',
	bio: 'my bio',
	gender: 'female',
	date_of_birth: '1990-01-02'
};

const saveButton = () => screen.getByRole('button', { name: 'Save' });

describe('Account tab after its loads (#259)', () => {
	beforeEach(() => {
		// The session as sign-in leaves it: no bio, gender or birth date, and the image route.
		useAuthStore.setState({
			token: 'jwt',
			user: { id: 'u1', name: 'Ann', role: 'user', profile_image_url: '/api/v1/users/u1/profile/image' }
		} as never);
		useConfigStore.setState({ config: { name: 'x', version: '1', features: { enable_api_keys: false } } } as never);
		vi.mocked(auths.getSessionUser).mockResolvedValue(sessionUser);
		vi.mocked(users.getUserVariables).mockResolvedValue({ variables: { team: 'a' } });
		vi.mocked(auths.updateUserProfile).mockImplementation(async (_t, body) => ({ id: 'u1', ...body }));
		vi.mocked(users.updateUserVariables).mockImplementation(async (_t, variables) => ({ variables }));
	});
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it('saves what it loaded, with the change, once something changed (#951)', async () => {
		render(<Account />);
		await screen.findByDisplayValue('my bio');
		expect(saveButton()).toBeDisabled();
		expect(screen.getByText('All changes saved')).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ann B' } });
		expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
		expect(saveButton()).toBeEnabled();
		fireEvent.click(saveButton());
		await waitFor(() => expect(users.updateUserVariables).toHaveBeenCalledWith('jwt', { team: 'a' }));
		expect(auths.updateUserProfile).toHaveBeenCalledWith('jwt', {
			name: 'Ann B',
			profile_image_url: 'data:image/png;base64,AAAA',
			bio: 'my bio',
			gender: 'female',
			date_of_birth: '1990-01-02'
		});
		expect(toastError).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.getByText('All changes saved')).toBeInTheDocument());
	});

	it('does not bring back a session that ended while the profile was saving', async () => {
		let finish: () => void = () => {};
		vi.mocked(users.updateUserVariables).mockImplementation(
			(_t, variables) =>
				new Promise((resolve) => {
					finish = () => resolve({ variables });
				})
		);
		render(<Account />);
		await screen.findByDisplayValue('my bio');
		fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ann B' } });
		fireEvent.click(saveButton());
		await waitFor(() => expect(users.updateUserVariables).toHaveBeenCalled());
		act(() => useAuthStore.getState().clearSession());
		await act(async () => finish());
		expect(useAuthStore.getState()).toMatchObject({ status: 'anonymous', token: null, user: null });
	});

	it('marks Bio, Gender and Birth date optional, each help naming the prompt variable it fills (#1088)', async () => {
		render(<Account />);
		await screen.findByDisplayValue('my bio');
		const bio = screen.getByRole('textbox', { name: 'Bio (optional)' });
		expect(bio).toHaveAccessibleDescription('Fills {{USER_BIO}} in any prompt that uses it.');
		expect(bio).not.toHaveAttribute('placeholder');
		expect(screen.getByRole('combobox', { name: 'Gender (optional)' })).toHaveAccessibleDescription(
			'Fills {{USER_GENDER}} in any prompt that uses it.'
		);
		expect(screen.getByLabelText('Birth date (optional)')).toHaveAccessibleDescription(
			'Fills {{USER_BIRTH_DATE}} and {{USER_AGE}} in any prompt that uses them.'
		);
		expect(screen.getByLabelText('Name')).not.toHaveAccessibleDescription();
	});

	it('a custom gender is a field of its own, described like the select', async () => {
		vi.mocked(auths.getSessionUser).mockResolvedValue({ ...sessionUser, gender: 'nonbinary' });
		render(<Account />);
		const custom = await screen.findByRole('textbox', { name: 'Custom gender' });
		expect(custom).toHaveValue('nonbinary');
		expect(custom).not.toHaveAttribute('placeholder');
		expect(custom).toHaveAccessibleDescription('Fills {{USER_GENDER}} in any prompt that uses it.');
		fireEvent.change(screen.getByLabelText('Birth date (optional)'), { target: { value: '1991-03-04' } });
		fireEvent.click(saveButton());
		await waitFor(() =>
			expect(auths.updateUserProfile).toHaveBeenCalledWith(
				'jwt',
				expect.objectContaining({ gender: 'nonbinary', date_of_birth: '1991-03-04' })
			)
		);
	});

	it('Discard changes puts back what was loaded', async () => {
		render(<Account />);
		await screen.findByDisplayValue('my bio');
		fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Someone else' } });
		fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
		expect(screen.getByLabelText('Name')).toHaveValue('Ann');
		expect(saveButton()).toBeDisabled();
	});

	it.each([
		[
			'the profile',
			() => vi.mocked(auths.getSessionUser).mockRejectedValue('profile load failed'),
			'profile load failed'
		],
		[
			'the variables',
			() => vi.mocked(users.getUserVariables).mockRejectedValue('variables load failed'),
			'variables load failed'
		]
	])('shows the error and will not save when loading %s fails', async (_what, fail, message) => {
		fail();
		render(<Account />);
		await screen.findByLabelText('Name');
		await waitFor(() => expect(toastError).toHaveBeenCalledWith(message));
		expect(saveButton()).toBeDisabled();
		expect(screen.getByText(/didn't load/)).toBeInTheDocument();
		// Enter in a field submits the form even without the button.
		fireEvent.submit(saveButton().closest('form') as HTMLFormElement);
		await Promise.resolve();
		expect(auths.updateUserProfile).not.toHaveBeenCalled();
		expect(users.updateUserVariables).not.toHaveBeenCalled();
	});

	it('says nothing about a load that fails after the tab is closed', async () => {
		let reject: (reason: unknown) => void = () => {};
		vi.mocked(auths.getSessionUser).mockReturnValue(
			new Promise((_resolve, fail) => {
				reject = fail;
			})
		);
		const { unmount } = render(<Account />);
		expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
		unmount();
		reject('profile load failed');
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(toastError).not.toHaveBeenCalled();
	});
});

describe('Account tab: the password fields have a form of their own (#260)', () => {
	beforeEach(() => {
		useAuthStore.setState({
			token: 'jwt',
			user: { id: 'u1', name: 'Ann', role: 'user', profile_image_url: '/api/v1/users/u1/profile/image' }
		} as never);
		useConfigStore.setState({
			config: {
				name: 'x',
				version: '1',
				features: { enable_api_keys: false, enable_login_form: true, enable_password_change_form: true }
			}
		} as never);
		vi.mocked(auths.getSessionUser).mockResolvedValue(sessionUser);
		vi.mocked(users.getUserVariables).mockResolvedValue({ variables: {} });
		vi.mocked(auths.updateUserPassword).mockResolvedValue(true);
	});
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	const fill = async () => {
		render(<Account />);
		const current = await screen.findByLabelText('Current password');
		fireEvent.change(current, { target: { value: 'old-pass' } });
		fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-pass' } });
		fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'new-pass' } });
		return current as HTMLInputElement;
	};

	it('submitting it changes the password and saves nothing else', async () => {
		const current = await fill();
		// What Enter in a password field submits is the form its `form=` names, a
		// form outside the tab's. (happy-dom ignores `form=`; the e2e spec presses Enter.)
		const form = document.getElementById(current.getAttribute('form') ?? '') as HTMLFormElement;
		expect(form).toHaveAttribute('aria-label', 'Change Password');
		expect(saveButton().closest('form')?.contains(form)).toBe(false);
		for (const field of ['New password', 'Confirm password'])
			expect(screen.getByLabelText(field)).toHaveAttribute('form', form.id);
		expect(screen.getByRole('button', { name: 'Update password' })).toHaveAttribute('form', form.id);
		fireEvent.submit(form);
		await waitFor(() => expect(auths.updateUserPassword).toHaveBeenCalledWith('jwt', 'old-pass', 'new-pass'));
		expect(auths.updateUserProfile).not.toHaveBeenCalled();
		expect(users.updateUserVariables).not.toHaveBeenCalled();
	});

	it('sends one change at a time, however often it is submitted', async () => {
		let answer: (ok: boolean) => void = () => {};
		vi.mocked(auths.updateUserPassword).mockImplementation(() => new Promise((resolve) => (answer = resolve)));
		const current = await fill();
		const form = document.getElementById(current.getAttribute('form') ?? '') as HTMLFormElement;
		fireEvent.submit(form);
		fireEvent.submit(form);
		await waitFor(() => expect(screen.getByRole('button', { name: 'Update password' })).toBeDisabled());
		fireEvent.submit(form);
		expect(auths.updateUserPassword).toHaveBeenCalledTimes(1);
		answer(false);
		await waitFor(() => expect(screen.getByRole('button', { name: 'Update password' })).toBeDisabled());
		// Refused: the fields are cleared, so the button stays off until they are filled again.
		expect(screen.getByLabelText('Current password')).toHaveValue('');
	});

	it('does nothing while a password is missing', async () => {
		render(<Account />);
		const current = await screen.findByLabelText('Current password');
		fireEvent.submit(document.getElementById(current.getAttribute('form') ?? '') as HTMLFormElement);
		await Promise.resolve();
		expect(auths.updateUserPassword).not.toHaveBeenCalled();
	});

	it("the tab's Save does not change the password", async () => {
		vi.mocked(auths.updateUserProfile).mockImplementation(async (_t, body) => ({ id: 'u1', ...body }));
		vi.mocked(users.updateUserVariables).mockImplementation(async (_t, variables) => ({ variables }));
		await fill();
		fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ann B' } });
		fireEvent.click(saveButton());
		await waitFor(() => expect(auths.updateUserProfile).toHaveBeenCalled());
		expect(auths.updateUserPassword).not.toHaveBeenCalled();
	});
});

describe('Account tab: the API key (#526)', () => {
	beforeEach(() => {
		useAuthStore.setState({
			token: 'jwt',
			user: { id: 'u1', name: 'Ann', role: 'admin', profile_image_url: '/api/v1/users/u1/profile/image' }
		} as never);
		useConfigStore.setState({ config: { name: 'x', version: '1', features: { enable_api_keys: true } } } as never);
		// No answer queued by an earlier test is left over.
		vi.mocked(auths.getAPIKey).mockReset();
		vi.mocked(auths.getSessionUser).mockResolvedValue(sessionUser);
		vi.mocked(users.getUserVariables).mockResolvedValue({ variables: {} });
	});
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it('does not offer to create a key when the key failed to load, which would replace it', async () => {
		vi.mocked(auths.getAPIKey).mockRejectedValueOnce('Internal Server Error');
		render(<Account />);

		expect(await screen.findByText(/The API key could not be loaded: Internal Server Error/)).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Create new secret key' })).toBeNull();
	});

	it('loads the key again on Try again', async () => {
		vi.mocked(auths.getAPIKey).mockRejectedValueOnce('Internal Server Error').mockResolvedValueOnce('sk-1');
		render(<Account />);
		fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

		expect(await screen.findByDisplayValue('sk-1')).toBeInTheDocument();
		expect(screen.queryByText(/could not be loaded/)).toBeNull();
	});

	it('cannot be clicked again while it is loading the key', async () => {
		let answer: (key: string) => void = () => undefined;
		vi.mocked(auths.getAPIKey)
			.mockRejectedValueOnce('Internal Server Error')
			.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		render(<Account />);
		const retry = await screen.findByRole('button', { name: 'Try again' });
		fireEvent.click(retry);

		await waitFor(() => expect(retry).toBeDisabled());
		fireEvent.click(retry);
		expect(auths.getAPIKey).toHaveBeenCalledTimes(2);
		answer('sk-1');
		expect(await screen.findByDisplayValue('sk-1')).toBeInTheDocument();
	});

	it('offers to create a key when there is none', async () => {
		vi.mocked(auths.getAPIKey).mockResolvedValueOnce(null);
		render(<Account />);

		expect(await screen.findByRole('button', { name: 'Create new secret key' })).toBeInTheDocument();
	});

	it('shows a key that loaded', async () => {
		vi.mocked(auths.getAPIKey).mockResolvedValueOnce('sk-1');
		render(<Account />);

		expect(await screen.findByDisplayValue('sk-1')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Create new secret key' })).toBeNull();
	});

	it('asks before Regenerate replaces the key, and keeps it on Cancel (#677)', async () => {
		vi.mocked(auths.getAPIKey).mockResolvedValueOnce('sk-1');
		render(<Account />);
		fireEvent.click(await screen.findByRole('button', { name: 'Regenerate API key' }));

		expect(await screen.findByText('Anything using the current key will stop working.')).toBeInTheDocument();
		expect(auths.createAPIKey).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(auths.createAPIKey).not.toHaveBeenCalled();
		expect(screen.getByDisplayValue('sk-1')).toBeInTheDocument();
	});

	it('replaces the key once Regenerate is confirmed (#677)', async () => {
		vi.mocked(auths.getAPIKey).mockResolvedValueOnce('sk-1');
		vi.mocked(auths.createAPIKey).mockResolvedValueOnce('sk-2');
		render(<Account />);
		fireEvent.click(await screen.findByRole('button', { name: 'Regenerate API key' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

		expect(await screen.findByDisplayValue('sk-2')).toBeInTheDocument();
		expect(auths.createAPIKey).toHaveBeenCalledWith('jwt');
	});
});
