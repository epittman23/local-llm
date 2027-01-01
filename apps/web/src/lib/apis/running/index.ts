import { WEBUI_BASE_URL } from '@/lib/constants';
import { errorBody } from '../errors';

/** What a restart of the backend would end, and the served model (`GET /api/running`, admin only). */
export type RunningWork = {
	/** Chat replies being written. */
	replies: number;
	jobs: ('tests' | 'tune' | 'prescreen' | 'retrieval')[];
	/** Uploaded files still being processed. */
	uploads: number;
	/** The served model's profile, or null. */
	served: string | null;
};

export async function getRunningWork(token: string): Promise<RunningWork> {
	const res = await fetch(`${WEBUI_BASE_URL}/api/running`, {
		headers: { Authorization: `Bearer ${token}` },
		signal: AbortSignal.timeout(5000)
	});
	if (!res.ok) throw await errorBody(res);
	return res.json();
}
