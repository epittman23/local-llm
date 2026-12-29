import { errorBody, errorDetail } from '@/lib/apis/errors';
import { WEBUI_API_BASE_URL } from '@/lib/constants';

/** A device its owner turned notifications on for. The server never returns its address or keys. */
export type PushDevice = { id: string; label: string; created_at: number; last_sent_at: number | null };

const request = async <T>(token: string, path: string, method = 'GET', body?: object): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/push${path}`, {
		method,
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
		...(body ? { body: JSON.stringify(body) } : {})
	});
	if (!res.ok) throw new Error(String(errorDetail(await errorBody(res))));
	return res.json();
};

export const getPushKey = (token: string) => request<{ public_key: string }>(token, '/key');

export const getPushDevices = (token: string) => request<PushDevice[]>(token, '/devices');

export const addPushDevice = (
	token: string,
	device: { endpoint: string; p256dh: string; auth: string; label: string }
) => request<PushDevice>(token, '/devices', 'POST', device);

export const removePushDevice = (token: string, id: string) =>
	request<{ ok: boolean }>(token, `/devices/${encodeURIComponent(id)}`, 'DELETE');

export const testPushDevice = (token: string, id: string) =>
	request<{ ok: boolean }>(token, `/devices/${encodeURIComponent(id)}/test`, 'POST');
