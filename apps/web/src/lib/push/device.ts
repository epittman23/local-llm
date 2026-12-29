import { addPushDevice, getPushKey, type PushDevice, removePushDevice } from '@/lib/apis/push';
import { isAppleTouch, isInstalledApp } from '@/lib/homeScreen';
import { useAuthStore } from '@/lib/stores/authStore';

/** This browser's row on the server, kept so the page can say which device it is. */
const DEVICE_KEY = 'pushDevice';
/** Who turned it on: the next person to sign in here has not. */
const OWNER_KEY = 'pushDeviceUser';
/** Signing out waits no longer than this for the device to be removed. */
const FORGET_MS = 2000;

export const thisDeviceId = () => localStorage.getItem(DEVICE_KEY);

/**
 * Whether this browser can be told: `install` on an iPhone or iPad outside
 * the installed app, where Safari has no notifications, and `insecure` on a
 * plain http address, where no browser has. The desktop app's window has no
 * push service behind it.
 */
export function pushSupport(): 'ready' | 'install' | 'insecure' | 'unsupported' {
	if ('lllmDesktop' in window) return 'unsupported';
	if (!window.isSecureContext) return 'insecure';
	if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'ready';
	return isAppleTouch() && !isInstalledApp() ? 'install' : 'unsupported';
}

/** A name to tell devices apart by, from what the browser says it is. */
export function deviceLabel(): string {
	const agent = navigator.userAgent;
	if (isAppleTouch()) return /iPhone|iPod/.test(agent) ? 'iPhone' : 'iPad';
	const browser = /Edg\//.test(agent)
		? 'Edge'
		: /Firefox\//.test(agent)
			? 'Firefox'
			: /Chrome\//.test(agent)
				? 'Chrome'
				: /Safari\//.test(agent)
					? 'Safari'
					: 'Browser';
	const system = /Android/.test(agent)
		? 'Android'
		: /Windows/.test(agent)
			? 'Windows'
			: /Macintosh/.test(agent)
				? 'Mac'
				: /Linux/.test(agent)
					? 'Linux'
					: null;
	return system ? `${browser} on ${system}` : browser;
}

const currentSubscription = async () => {
	if (!('serviceWorker' in navigator)) return null;
	const registration = await navigator.serviceWorker.getRegistration('/');
	return (await registration?.pushManager?.getSubscription()) ?? null;
};

/** Whether this browser still holds its subscription; a person can clear it without the server knowing. */
export const isSubscribed = async () => Boolean(await currentSubscription());

/** Asks for permission, subscribes and records this device. Call it from a tap: iOS asks only then. */
export async function turnOnPush(token: string): Promise<PushDevice> {
	if ((await Notification.requestPermission()) !== 'granted') {
		throw new Error("Notifications are blocked for this app. Allow them in your device's or browser's settings.");
	}
	const { public_key } = await getPushKey(token);
	await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
	const registration = await navigator.serviceWorker.ready;
	// One made for an earlier server key cannot be reused.
	await (await registration.pushManager.getSubscription())?.unsubscribe();
	const subscription = await registration.pushManager.subscribe({
		userVisibleOnly: true,
		applicationServerKey: public_key
	});
	try {
		const { endpoint, keys } = subscription.toJSON();
		if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('This browser gave no address for notifications.');
		const device = await addPushDevice(token, {
			endpoint,
			p256dh: keys.p256dh,
			auth: keys.auth,
			label: deviceLabel()
		});
		localStorage.setItem(DEVICE_KEY, device.id);
		localStorage.setItem(OWNER_KEY, useAuthStore.getState().user?.id ?? '');
		return device;
	} catch (error) {
		await subscription.unsubscribe().catch(() => false);
		throw error;
	}
}

/** Stops telling this device: the browser drops its address, and the server its row (not without a token). */
export async function turnOffPush(token: string | null): Promise<void> {
	const id = thisDeviceId();
	localStorage.removeItem(DEVICE_KEY);
	localStorage.removeItem(OWNER_KEY);
	// Each whether or not the other works: either alone ends the notifications.
	const [browser, server] = await Promise.allSettled([
		currentSubscription().then((subscription) => subscription?.unsubscribe()),
		id && token ? removePushDevice(token, id) : Promise.resolve()
	]);
	if (browser.status === 'rejected' && server.status === 'rejected') throw server.reason;
}

/** turnOffPush() for signing out, which it must not hold up or fail. */
export async function forgetThisDevice(token: string | null): Promise<void> {
	if (!thisDeviceId()) return;
	await Promise.race([
		turnOffPush(token).catch(() => undefined),
		new Promise((resolve) => setTimeout(resolve, FORGET_MS))
	]);
}

/**
 * Puts right what changed while the app was closed. A subscription the
 * browser dropped, as iOS can, is made again. One that someone else turned on
 * in this browser ends, or it would tell this person about their replies.
 */
export async function checkPush(token: string, userId: string): Promise<void> {
	// One tab at a time, or two would each subscribe and only one row would be known here.
	if (navigator.locks) await navigator.locks.request('push-check', () => check(token, userId));
	else await check(token, userId);
}

async function check(token: string, userId: string): Promise<void> {
	const id = thisDeviceId();
	if (!id || pushSupport() !== 'ready') return;
	const subscription = await currentSubscription();
	if (localStorage.getItem(OWNER_KEY) !== userId) {
		localStorage.removeItem(DEVICE_KEY);
		localStorage.removeItem(OWNER_KEY);
		await subscription?.unsubscribe();
		return;
	}
	// Only while still allowed: asking again belongs to a tap.
	if (subscription || Notification.permission !== 'granted') return;
	await turnOnPush(token);
	await removePushDevice(token, id).catch(() => undefined);
}
