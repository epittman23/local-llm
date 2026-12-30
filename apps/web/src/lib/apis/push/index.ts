import { WEBUI_API_BASE_URL } from '@/lib/constants';
import { errorBody, errorDetail } from '@/lib/apis/errors';

/** A device its owner turned notifications on for. The server never returns its address or keys. */
export type PushDevice = { id: string; label: string; created_at: number; last_sent_at: number | null };

const headers = (token: string) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });

const answer = async <T>(res: Response): Promise<T> => {
	if (!res.ok) throw new Error(String(errorDetail(await errorBody(res))));
	return res.json();
};

export const getPushKey = async (token: string) =>
	answer<{ public_key: string }>(await fetch(`${WEBUI_API_BASE_URL}/push/key`, { headers: headers(token) }));

export const getPushDevices = async (token: string) =>
	answer<PushDevice[]>(await fetch(`${WEBUI_API_BASE_URL}/push/devices`, { headers: headers(token) }));

export const addPushDevice = async (
	token: string,
	device: { endpoint: string; p256dh: string; auth: string; label: string }
) =>
	answer<PushDevice>(
		await fetch(`${WEBUI_API_BASE_URL}/push/devices`, {
			method: 'POST',
			headers: headers(token),
			body: JSON.stringify(device)
		})
	);

export const removePushDevice = async (token: string, id: string) =>
	answer<{ ok: boolean }>(
		await fetch(`${WEBUI_API_BASE_URL}/push/devices/${encodeURIComponent(id)}`, {
			method: 'DELETE',
			headers: headers(token)
		})
	);

export const testPushDevice = async (token: string, id: string) =>
	answer<{ ok: boolean }>(
		await fetch(`${WEBUI_API_BASE_URL}/push/devices/${encodeURIComponent(id)}/test`, {
			method: 'POST',
			headers: headers(token)
		})
	);
