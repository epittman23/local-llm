import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/apis/push';
import { useAuthStore } from '@/lib/stores/authStore';
import { checkPush, deviceLabel, forgetThisDevice, pushSupport, thisDeviceId, turnOffPush, turnOnPush } from './device';

vi.mock('@/lib/apis/push', () => ({ addPushDevice: vi.fn(), getPushKey: vi.fn(), removePushDevice: vi.fn() }));

const unsubscribe = vi.fn(async () => true);
const subscription = {
	unsubscribe,
	toJSON: () => ({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'point', auth: 'secret' } })
};
const pushManager = { getSubscription: vi.fn(), subscribe: vi.fn() };
const requestPermission = vi.fn();

const agent = (userAgent: string, maxTouchPoints = 0) => {
	vi.stubGlobal('navigator', {
		userAgent,
		platform: /iPhone/.test(userAgent) ? 'iPhone' : '',
		maxTouchPoints,
		serviceWorker: {
			register: vi.fn(),
			ready: Promise.resolve({ pushManager }),
			getRegistration: async () => ({ pushManager })
		}
	});
};

beforeEach(() => {
	localStorage.clear();
	agent('Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36');
	vi.stubGlobal('Notification', { requestPermission, permission: 'granted' });
	useAuthStore.setState({ user: { id: 'u1' } } as never);
	vi.stubGlobal('PushManager', class {});
	vi.stubGlobal('isSecureContext', true);
	requestPermission.mockResolvedValue('granted');
	pushManager.getSubscription.mockResolvedValue(null);
	pushManager.subscribe.mockResolvedValue(subscription);
	vi.mocked(api.getPushKey).mockResolvedValue({ public_key: 'server-key' });
	vi.mocked(api.addPushDevice).mockResolvedValue({ id: 'dev-1', label: 'x', created_at: 1, last_sent_at: null });
	vi.mocked(api.removePushDevice).mockResolvedValue({ ok: true });
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	vi.useRealTimers();
});

describe('turning notifications on for this device', () => {
	it('subscribes with the server key and records the device under its name', async () => {
		await turnOnPush('jwt');
		expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: 'server-key' });
		expect(api.addPushDevice).toHaveBeenCalledWith('jwt', {
			endpoint: 'https://web.push.apple.com/x',
			p256dh: 'point',
			auth: 'secret',
			label: 'Chrome on Linux'
		});
		expect(thisDeviceId()).toBe('dev-1');
	});

	it('says so when permission is refused, and subscribes to nothing', async () => {
		requestPermission.mockResolvedValue('denied');
		await expect(turnOnPush('jwt')).rejects.toThrow('Notifications are blocked');
		expect(pushManager.subscribe).not.toHaveBeenCalled();
	});

	it('leaves no subscription behind when the server does not record it', async () => {
		vi.mocked(api.addPushDevice).mockRejectedValue(new Error('no'));
		await expect(turnOnPush('jwt')).rejects.toThrow('no');
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(thisDeviceId()).toBeNull();
	});
});

describe('turning them off', () => {
	beforeEach(() => {
		localStorage.setItem('pushDevice', 'dev-1');
		pushManager.getSubscription.mockResolvedValue(subscription);
	});

	it('ends it in the browser and on the server', async () => {
		await turnOffPush('jwt');
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(api.removePushDevice).toHaveBeenCalledWith('jwt', 'dev-1');
		expect(thisDeviceId()).toBeNull();
	});

	it('still ends it in the browser when the server cannot be reached', async () => {
		vi.mocked(api.removePushDevice).mockRejectedValue(new Error('offline'));
		await turnOffPush('jwt');
		expect(unsubscribe).toHaveBeenCalledOnce();
	});

	it('never holds up a sign-out', async () => {
		vi.useFakeTimers();
		pushManager.getSubscription.mockReturnValue(new Promise(() => {}));
		const done = vi.fn();
		void forgetThisDevice('jwt').then(done);
		await vi.advanceTimersByTimeAsync(2000);
		expect(done).toHaveBeenCalled();
	});
});

describe('opening the app again', () => {
	beforeEach(async () => {
		await turnOnPush('jwt');
		vi.clearAllMocks();
		vi.mocked(api.addPushDevice).mockResolvedValue({ id: 'dev-2', label: 'x', created_at: 2, last_sent_at: null });
	});

	it('subscribes again when the browser dropped the subscription, in place of the old row', async () => {
		await checkPush('jwt', 'u1');
		expect(thisDeviceId()).toBe('dev-2');
		expect(api.removePushDevice).toHaveBeenCalledWith('jwt', 'dev-1');
	});

	it('leaves a working subscription alone, and asks for nothing once it is not allowed', async () => {
		pushManager.getSubscription.mockResolvedValue(subscription);
		await checkPush('jwt', 'u1');
		pushManager.getSubscription.mockResolvedValue(null);
		vi.stubGlobal('Notification', { requestPermission, permission: 'denied' });
		await checkPush('jwt', 'u1');
		expect(api.addPushDevice).not.toHaveBeenCalled();
		expect(requestPermission).not.toHaveBeenCalled();
	});

	it("ends another person's subscription in this browser instead of taking it over", async () => {
		pushManager.getSubscription.mockResolvedValue(subscription);
		await checkPush('jwt', 'u2');
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(thisDeviceId()).toBeNull();
		expect(api.addPushDevice).not.toHaveBeenCalled();
	});
});

describe('what a browser can do', () => {
	const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Version/26.0 Mobile/15E148 Safari/604.1';

	it('is ready with a service worker, push and notifications', () => {
		expect(pushSupport()).toBe('ready');
	});

	it('asks an iPhone to install the app first, where Safari has no push', () => {
		agent(iphone, 5);
		// Absent, not undefined: the check is `in window`.
		vi.unstubAllGlobals();
		agent(iphone, 5);
		vi.stubGlobal('isSecureContext', true);
		expect(pushSupport()).toBe('install');
	});

	it('is not offered in the desktop app, whose window has no push service', () => {
		vi.stubGlobal('lllmDesktop', {});
		expect(pushSupport()).toBe('unsupported');
	});

	it('says an http address is the reason', () => {
		vi.stubGlobal('isSecureContext', false);
		expect(pushSupport()).toBe('insecure');
	});

	it.each([
		[iphone, 'iPhone'],
		['Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile Safari/537.36', 'Chrome on Android'],
		['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36 Edg/140.0', 'Edge on Windows'],
		['Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0', 'Firefox on Linux']
	])('names %s', (userAgent, name) => {
		agent(userAgent);
		expect(deviceLabel()).toBe(name);
	});
});
