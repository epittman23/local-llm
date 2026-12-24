import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRunningWork, type RunningWork } from '@/lib/apis/running';
import { NO_UPDATE, type UpdateState, useUpdateStore, whatUpdatingEnds } from '@/lib/desktop/updates';
import { useUnsavedWork } from '@/lib/ui/unsavedWork';
import { UpdateNotice } from './UpdateNotice';

vi.mock('@/lib/apis/running', () => ({ getRunningWork: vi.fn() }));

const IDLE: RunningWork = { replies: 0, jobs: [], uploads: 0, served: null };
const BACKEND: UpdateState = { ...NO_UPDATE, status: 'available', offer: 3, effect: 'backend' };

let send: (state: UpdateState) => void;
const bridge = {
	get: vi.fn(async () => NO_UPDATE),
	onChange: vi.fn((callback: typeof send) => {
		send = callback;
		return () => {};
	}),
	apply: vi.fn(async () => {}),
	dismiss: vi.fn(async () => {}),
	openLog: vi.fn(async () => {})
};
const desktop = window as { lllmDesktop?: unknown };

beforeEach(() => {
	desktop.lllmDesktop = { platform: 'linux', updates: bridge };
	vi.mocked(getRunningWork).mockResolvedValue(IDLE);
});
afterEach(() => {
	cleanup();
	delete desktop.lllmDesktop;
	sessionStorage.clear();
	useUpdateStore.setState({ update: NO_UPDATE });
	vi.clearAllMocks();
});

async function show(state: UpdateState, extra?: React.ReactNode) {
	render(
		<>
			{extra}
			<UpdateNotice />
		</>
	);
	await act(async () => send(state));
}
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
function Unsaved() {
	useUnsavedWork(true);
	return null;
}

describe('UpdateNotice', () => {
	it.each([
		['a browser', undefined],
		['an installed app from before updates', { platform: 'linux', version: '0.1.0' }]
	])('shows nothing in %s', (_name, value) => {
		desktop.lllmDesktop = value;
		render(<UpdateNotice />);
		expect(screen.queryByText('Update available')).toBeNull();
	});

	it('updates at once when nothing is running, naming the offer it showed', async () => {
		await show(BACKEND);
		await press('Update available');
		expect(bridge.apply).toHaveBeenCalledWith(3);
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('asks first when something is running, and Cancel changes nothing', async () => {
		vi.mocked(getRunningWork).mockResolvedValue({ replies: 2, jobs: ['tests'], uploads: 1, served: 'ling3' });
		await show(BACKEND);
		await press('Update available');
		const dialog = screen.getByRole('alertdialog', { name: 'Update local-llm now?' });
		expect(dialog).toHaveTextContent('2 replies being written');
		expect(dialog).toHaveTextContent('A Tests run');
		expect(dialog).toHaveTextContent('1 file being processed');
		expect(dialog).toHaveTextContent('The served model, ling3, keeps running.');
		await press('Cancel');
		expect(bridge.apply).not.toHaveBeenCalled();

		await press('Update available');
		await press('Update Anyway');
		expect(bridge.apply).toHaveBeenCalledWith(3);
	});

	it('goes ahead with only a served model that keeps running, and asks when it would stop', async () => {
		vi.mocked(getRunningWork).mockResolvedValue({ ...IDLE, served: 'ling3' });
		await show({ ...BACKEND, stopsModel: true });
		await press('Update available');
		expect(screen.getByRole('alertdialog')).toHaveTextContent('The served model, ling3');
		expect(screen.getByRole('alertdialog')).not.toHaveTextContent('keeps running');
		await press('Cancel');
		await act(async () => send({ ...BACKEND, offer: 4 }));
		await press('Update available');
		expect(bridge.apply).toHaveBeenCalledWith(4);
	});

	it('asks when the server cannot say what is running', async () => {
		vi.mocked(getRunningWork).mockRejectedValue(new Error('403'));
		await show(BACKEND);
		await press('Update available');
		expect(screen.getByRole('alertdialog')).toHaveTextContent('Anything still running');
		expect(bridge.apply).not.toHaveBeenCalled();
	});

	it('updates the interface at once and keeps unsaved work: the page waits for Reload', async () => {
		await show({ ...BACKEND, effect: 'page' }, <Unsaved />);
		await press('Update available');
		expect(getRunningWork).not.toHaveBeenCalled();
		expect(bridge.apply).toHaveBeenCalledWith(3);
		await act(async () => send({ ...NO_UPDATE, status: 'updated' }));
		expect(sessionStorage.getItem('lllm-updated')).toBeNull();
		expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
	});

	it('reloads by itself only in the window that asked, with nothing to lose', async () => {
		await show(BACKEND);
		await act(async () => send({ ...NO_UPDATE, status: 'updated' }));
		expect(sessionStorage.getItem('lllm-updated')).toBeNull();
		await act(async () => send(BACKEND));
		await press('Update available');
		await act(async () => send({ ...BACKEND, status: 'applying' }));
		await act(async () => send(NO_UPDATE));
		await act(async () => send({ ...NO_UPDATE, status: 'updated' }));
		expect(sessionStorage.getItem('lllm-updated')).toBe('1');
	});

	it('looks again once it is built, and asks only about what began since', async () => {
		await show(BACKEND);
		await press('Update available');
		await act(async () => send({ ...BACKEND, offer: 4, built: true }));
		expect(bridge.apply).toHaveBeenLastCalledWith(4);

		await act(async () => send({ ...BACKEND, offer: 5 }));
		await press('Update available');
		vi.mocked(getRunningWork).mockResolvedValue({ ...IDLE, replies: 1 });
		await act(async () => send({ ...BACKEND, offer: 6, built: true }));
		expect(screen.getByRole('alertdialog')).toHaveTextContent('1 reply being written');
		expect(bridge.apply).not.toHaveBeenCalledWith(6);
	});

	it('does not ask again when less is running than was agreed to', async () => {
		vi.mocked(getRunningWork).mockResolvedValue({ ...IDLE, replies: 2 });
		await show(BACKEND);
		await press('Update available');
		await press('Update Anyway');
		vi.mocked(getRunningWork).mockResolvedValue({ ...IDLE, replies: 1 });
		await act(async () => send({ ...BACKEND, offer: 4, built: true }));
		expect(bridge.apply).toHaveBeenLastCalledWith(4);
	});

	it('names another window that opened after the offer', async () => {
		await show({ ...BACKEND, effect: 'restart', otherWindows: false });
		bridge.get.mockResolvedValueOnce({ ...BACKEND, effect: 'restart', otherWindows: true });
		await press('Update available');
		expect(screen.getByRole('alertdialog')).toHaveTextContent('your other local-llm windows');
	});

	it('names a reply only this page receives, and for a full restart everything the window holds', () => {
		renderHook(() => useUnsavedWork(true, 'A reply in the Playground', true));
		renderHook(() => useUnsavedWork(true));
		sessionStorage.setItem('chat-draft:u:c', 'hi');
		expect(whatUpdatingEnds(BACKEND, IDLE)).toEqual(['A reply in the Playground']);
		expect(whatUpdatingEnds({ ...BACKEND, effect: 'restart', otherWindows: true }, IDLE)).toEqual([
			'A reply in the Playground',
			'Unsaved changes on this page',
			'Messages you have typed but not sent',
			'Anything unsaved in your other local-llm windows'
		]);
	});

	it('closes the question when the offer changes under it', async () => {
		vi.mocked(getRunningWork).mockResolvedValue({ ...IDLE, replies: 1 });
		await show(BACKEND);
		await press('Update available');
		await act(async () => send({ ...BACKEND, offer: 4, stopsModel: true }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(bridge.apply).not.toHaveBeenCalled();
	});

	it('says the step while it runs, and offers the log and another try when it fails', async () => {
		await show({ ...BACKEND, status: 'applying', step: 'Restarting the server' });
		expect(screen.getByText('Restarting the server…')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();

		await act(async () => send({ ...BACKEND, status: 'failed', message: 'It did not build.' }));
		expect(screen.getByText('It did not build.')).toBeInTheDocument();
		await press('Open log');
		expect(bridge.openLog).toHaveBeenCalled();
		await press('Dismiss');
		expect(bridge.dismiss).toHaveBeenCalledWith(3);

		await act(async () => send({ ...BACKEND, status: 'failed', message: 'It is down.', needsRestart: true }));
		expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
		await press('Restart local-llm');
		expect(bridge.apply).toHaveBeenCalledWith(3);
	});

	it.each([
		['blocked', 'The checkout is on the branch feature.', 'The checkout is on the branch feature.'],
		['desktop', undefined, 'The desktop app itself has changed.']
	] as const)('only tells when it is %s', async (effect, message, shown) => {
		await show({ ...BACKEND, effect, message });
		expect(screen.getByText(shown, { exact: false })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Update available' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
	});

	it('says when part of an update is in the desktop app itself', async () => {
		await show({ ...BACKEND, desktop: true });
		expect(screen.getByText(/rebuild and reinstall/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Update available' })).toBeInTheDocument();
	});

	it('says that it worked once the page is back', async () => {
		const success = vi.spyOn(toast, 'success');
		sessionStorage.setItem('lllm-updated', '1');
		await act(async () => void render(<UpdateNotice />));
		expect(success).toHaveBeenCalledWith('local-llm was updated');
		expect(sessionStorage.getItem('lllm-updated')).toBeNull();
	});

	it('has another window reload itself, asking about its own unsaved changes', async () => {
		await show({ ...NO_UPDATE, status: 'updated' }, <Unsaved />);
		await press('Reload');
		expect(screen.getByRole('alertdialog', { name: 'Reload this window?' })).toBeInTheDocument();
		expect(bridge.apply).not.toHaveBeenCalled();
	});
});

it('counts a served model as stopped by a full restart', () => {
	const lines = whatUpdatingEnds({ ...BACKEND, effect: 'restart' }, { ...IDLE, served: 'ling3' });
	expect(lines).toEqual(['The served model, ling3']);
});
