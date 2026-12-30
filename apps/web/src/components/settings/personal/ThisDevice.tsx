import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { SettingRow, SettingSwitch, SettingsSection } from '@/components/settings/controls';
import { Button } from '@/components/ui/button';
import { getPushDevices, removePushDevice, testPushDevice } from '@/lib/apis/push';
import { isSubscribed, pushSupport, thisDeviceId, turnOffPush, turnOnPush } from '@/lib/push/device';
import { useAuthStore } from '@/lib/stores/authStore';

const WHY_NOT = {
	install:
		'On an iPhone or iPad, add the app to your home screen first: General has the steps. Then turn this on there.',
	insecure: 'This address is not secure (https), and browsers allow notifications only on one that is.',
	unsupported: 'Web apps cannot send notifications here. Use a browser or a phone.'
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Notifications sent to a device by its push service, with the app closed:
 * on or off here, a test, and the account's other devices
 * (docs/plans/mobile-app.md, phase 3). They never say what a chat is about.
 */
export function ThisDevice() {
	const token = useAuthStore((s) => s.token) ?? '';
	const [support] = useState(pushSupport);
	const [busy, setBusy] = useState(false);
	const devices = useQuery({
		queryKey: ['push-devices'],
		queryFn: async () => ({ list: await getPushDevices(token), subscribed: await isSubscribed().catch(() => false) })
	});
	const list = devices.data?.list ?? [];
	const here = devices.data?.subscribed ? list.find((device) => device.id === thisDeviceId()) : undefined;
	const others = list.filter((device) => device !== here);

	const run = async (work: () => Promise<unknown>, done?: string) => {
		setBusy(true);
		try {
			await work();
			if (done) toast.success(done);
		} catch (error) {
			toast.error(message(error));
		} finally {
			await devices.refetch();
			setBusy(false);
		}
	};

	return (
		<SettingsSection title="This device">
			{support !== 'ready' ? (
				<p className="text-foreground-muted text-dense">{WHY_NOT[support]}</p>
			) : devices.isPending ? (
				<p className="text-foreground-muted text-dense">Loading...</p>
			) : devices.isError ? (
				<div className="flex flex-wrap items-center gap-3">
					<p role="alert" className="text-destructive text-dense">
						Your devices could not be loaded: {message(devices.error)}
					</p>
					<Button type="button" variant="outline" size="sm" onClick={() => void devices.refetch()}>
						Try again
					</Button>
				</div>
			) : (
				<>
					<SettingRow
						label="Reply notifications"
						description="When a reply finishes, fails or needs an answer while you are not looking at the app. They never show what the chat says."
					>
						{(id) => (
							<SettingSwitch
								labelledBy={id}
								checked={Boolean(here)}
								onChange={(on) => {
									if (!busy) void run(() => (on ? turnOnPush(token) : turnOffPush(token)));
								}}
							/>
						)}
					</SettingRow>
					{here && (
						<div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={() => void run(() => testPushDevice(token, here.id), 'Test notification sent')}
							>
								Send a test
							</Button>
						</div>
					)}
				</>
			)}
			{others.length > 0 && (
				<div>
					<h4 className="text-foreground-strong font-strong">Your other devices</h4>
					<ul aria-label="Your other devices" className="mt-2 flex flex-col gap-2">
						{others.map((device) => (
							<li key={device.id} className="flex items-center justify-between gap-3">
								<span className="text-dense min-w-0">
									{device.label}
									<span className="text-foreground-muted">
										{' '}
										since {new Date(device.created_at * 1000).toLocaleDateString()}
									</span>
								</span>
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={busy}
									aria-label={`Remove ${device.label}`}
									onClick={() => void run(() => removePushDevice(token, device.id), `${device.label} removed`)}
								>
									Remove
								</Button>
							</li>
						))}
					</ul>
				</div>
			)}
		</SettingsSection>
	);
}
