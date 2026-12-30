import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '@/lib/apis/push';
import * as device from '@/lib/push/device';
import { useAuthStore } from '@/lib/stores/authStore';
import { ThisDevice } from './ThisDevice';

vi.mock('@/lib/apis/push', () => ({ getPushDevices: vi.fn(), removePushDevice: vi.fn(), testPushDevice: vi.fn() }));
vi.mock('@/lib/push/device', () => ({
	isSubscribed: vi.fn(),
	pushSupport: vi.fn(),
	thisDeviceId: vi.fn(),
	turnOffPush: vi.fn(),
	turnOnPush: vi.fn()
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const HERE = { id: 'here', label: 'Chrome on Linux', created_at: 1_790_000_000, last_sent_at: null };
const PHONE = { id: 'phone', label: 'iPhone', created_at: 1_790_000_000, last_sent_at: null };
const open = () =>
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<ThisDevice />
		</QueryClientProvider>
	);

beforeEach(() => {
	useAuthStore.setState({ token: 'jwt' } as never);
	vi.mocked(device.pushSupport).mockReturnValue('ready');
	vi.mocked(device.isSubscribed).mockResolvedValue(true);
	vi.mocked(device.thisDeviceId).mockReturnValue('here');
	vi.mocked(api.getPushDevices).mockResolvedValue([HERE, PHONE]);
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

it('shows this device as on, sends a test to it, and lists and removes the others', async () => {
	open();
	expect(await screen.findByRole('switch', { name: 'Reply notifications' })).toBeChecked();
	fireEvent.click(screen.getByRole('button', { name: 'Send a test' }));
	await waitFor(() => expect(api.testPushDevice).toHaveBeenCalledWith('jwt', 'here'));
	const others = within(screen.getByRole('list', { name: 'Your other devices' }));
	expect(others.getAllByRole('listitem')).toHaveLength(1);
	await waitFor(() => expect(others.getByRole('button', { name: 'Remove iPhone' })).toBeEnabled());
	fireEvent.click(others.getByRole('button', { name: 'Remove iPhone' }));
	await waitFor(() => expect(api.removePushDevice).toHaveBeenCalledWith('jwt', 'phone'));
});

it('is off when the browser has dropped its subscription, whatever the server still lists', async () => {
	vi.mocked(device.isSubscribed).mockResolvedValue(false);
	open();
	expect(await screen.findByRole('switch', { name: 'Reply notifications' })).not.toBeChecked();
	expect(screen.queryByRole('button', { name: 'Send a test' })).not.toBeInTheDocument();
});

it('turns on from the switch, and says why when it cannot', async () => {
	vi.mocked(api.getPushDevices).mockResolvedValue([]);
	vi.mocked(device.turnOnPush).mockRejectedValue(new Error('Notifications are blocked'));
	open();
	fireEvent.click(await screen.findByRole('switch', { name: 'Reply notifications' }));
	await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Notifications are blocked'));
	expect(screen.getByRole('switch', { name: 'Reply notifications' })).not.toBeChecked();
});

it('says what an iPhone needs first, and still lists the other devices', async () => {
	vi.mocked(device.pushSupport).mockReturnValue('install');
	vi.mocked(device.thisDeviceId).mockReturnValue(null);
	open();
	expect(screen.getByText(/add the app to your home screen first/)).toBeInTheDocument();
	expect(await screen.findByRole('button', { name: 'Remove iPhone' })).toBeInTheDocument();
	expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});

it('offers another try when the devices cannot be loaded', async () => {
	vi.mocked(api.getPushDevices).mockRejectedValueOnce(new Error('Server down'));
	open();
	expect(await screen.findByRole('alert')).toHaveTextContent('Server down');
	fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
	expect(await screen.findByRole('switch', { name: 'Reply notifications' })).toBeInTheDocument();
});
