import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewSwitch, type SwitchPreview, switchServe } from '@/lib/apis/benchmarks';
import { useAuthStore } from '@/lib/stores/authStore';
import { SwitchProfileDialog } from './SwitchProfileDialog';

vi.mock('@/lib/apis/benchmarks', () => ({ previewSwitch: vi.fn(), switchServe: vi.fn() }));

const serving: SwitchPreview = { current: { profile: 'ling3', model: 'ling-3.0-tiny' }, jobs: ['tune'], blocked: null };

function show() {
	const onSwitched = vi.fn();
	const onOpenChange = vi.fn();
	const onFailed = vi.fn();
	const view = render(
		<QueryClientProvider client={new QueryClient()}>
			<SwitchProfileDialog
				open
				onOpenChange={onOpenChange}
				profiles={[['qwen4', 'qwen4 (default) · Qwen4']]}
				onSwitched={onSwitched}
				onFailed={onFailed}
				returnFocusTo={() => null}
			/>
		</QueryClientProvider>
	);
	return { onSwitched, onOpenChange, onFailed, unmount: view.unmount };
}
const choose = async () => {
	fireEvent.keyDown(screen.getByRole('combobox', { name: 'Serve instead' }), { key: 'Enter' });
	fireEvent.click(await screen.findByRole('option', { name: /qwen4/ }));
};
const confirm = () => screen.getByRole('button', { name: 'Switch profile' });

describe('SwitchProfileDialog', () => {
	beforeEach(() => {
		useAuthStore.setState({ token: 't' });
		vi.mocked(previewSwitch).mockResolvedValue(serving);
	});
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it('says what stops, then stops only the jobs it named', async () => {
		vi.mocked(switchServe).mockResolvedValue({ started: true });
		const { onSwitched, onOpenChange } = show();
		expect(confirm()).toBeDisabled();
		await choose();
		expect(await screen.findByText('Serving it stops ling-3.0-tiny, and any reply it is writing.')).toBeInTheDocument();
		expect(screen.getByText(/The Tune sweep will stop/)).toBeInTheDocument();
		expect(switchServe).not.toHaveBeenCalled();

		fireEvent.click(confirm());
		await waitFor(() => expect(onSwitched).toHaveBeenCalledWith('qwen4'));
		expect(switchServe).toHaveBeenCalledWith('t', 'qwen4', ['tune']);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('cannot switch while something else holds the server', async () => {
		vi.mocked(previewSwitch).mockResolvedValue({ current: null, jobs: [], blocked: 'port 8090 is taken' });
		show();
		await choose();
		expect(await screen.findByText(/something this app did not start/)).toBeInTheDocument();
		expect(confirm()).toBeDisabled();
	});

	it('stays open on a refusal, says why, and asks again what a second try would stop', async () => {
		vi.mocked(switchServe).mockRejectedValue('stopping the Tests run was not confirmed');
		const { onSwitched, onOpenChange, onFailed } = show();
		await choose();
		await waitFor(() => expect(confirm()).toBeEnabled());
		vi.mocked(previewSwitch).mockResolvedValue({ ...serving, jobs: ['tests'] });
		fireEvent.click(confirm());
		expect(await screen.findByRole('alert')).toHaveTextContent('stopping the Tests run was not confirmed');
		expect(await screen.findByText('The Tests run on ling-3.0-tiny will stop.')).toBeInTheDocument();
		expect(onFailed).toHaveBeenCalledTimes(1);
		expect(onSwitched).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it('cannot be closed while the switch is under way, and follows nothing once the page is left', async () => {
		let started: (v: { started: boolean }) => void = () => {};
		vi.mocked(switchServe).mockReturnValue(new Promise((resolve) => (started = resolve)));
		const { onSwitched, onOpenChange, unmount } = show();
		await choose();
		await waitFor(() => expect(confirm()).toBeEnabled());
		fireEvent.click(confirm());
		expect(await screen.findByRole('button', { name: 'Switching…' })).toBeDisabled();
		expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
		expect(onOpenChange).not.toHaveBeenCalled();
		unmount();
		await act(async () => started({ started: true }));
		expect(onSwitched).not.toHaveBeenCalled();
	});

	it('offers another try when it cannot tell what is served', async () => {
		vi.mocked(previewSwitch).mockRejectedValueOnce('database unavailable');
		show();
		await choose();
		fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
		expect(await screen.findByText(/Serving it stops ling-3.0-tiny/)).toBeInTheDocument();
	});
});
