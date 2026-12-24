import { create } from 'zustand';
import type { RunningWork } from '@/lib/apis/running';

/** The desktop app's update, as apps/desktop/src/updates.ts sends it. */
export type UpdateState = {
	/** `updated`: another window of the app applied one, and this one still shows the page from before. */
	status: 'none' | 'available' | 'applying' | 'failed' | 'updated';
	/** Names this offer; the app acts only on the one it last sent. */
	offer: number;
	/** What applying it takes: `page` reloads, `backend` restarts the server process, `restart` everything. */
	effect: 'none' | 'desktop' | 'page' | 'backend' | 'restart' | 'blocked';
	stopsModel: boolean;
	desktop: boolean;
	step?: string;
	message?: string;
	/** After a failure: the server is down until everything is restarted. */
	needsRestart?: boolean;
};

export type UpdatesBridge = {
	get: () => Promise<UpdateState>;
	onChange: (callback: (state: UpdateState) => void) => () => void;
	apply: (offer: number) => Promise<void>;
	dismiss: (offer: number) => Promise<void>;
	openLog: () => Promise<void>;
};

/** `window.lllmDesktop.updates`; undefined in a browser, and in an installed app from before it had one. */
export function updatesBridge(): UpdatesBridge | undefined {
	return (window as { lllmDesktop?: { updates?: UpdatesBridge } }).lllmDesktop?.updates;
}

export const NO_UPDATE: UpdateState = { status: 'none', offer: 0, effect: 'none', stopsModel: false, desktop: false };

/** The update the desktop app last told this page about. UpdateNotice writes it. */
export const useUpdateStore = create<{ update: UpdateState }>(() => ({ update: NO_UPDATE }));

const JOBS: Record<RunningWork['jobs'][number], string> = {
	tests: 'A Tests run',
	tune: 'A Tune sweep, which you can resume',
	prescreen: 'A pre-screen'
};

/**
 * What applying `update` ends or loses, one line each; empty when it can go
 * ahead unasked. `work` is null when the server could not say.
 */
export function whatUpdatingEnds(update: UpdateState, work: RunningWork | null, unsaved: boolean): string[] {
	const lines: string[] = [];
	if (update.effect !== 'page') {
		if (!work) lines.push('Anything still running. The server did not say what is.');
		if (work && work.replies > 0) {
			const replies = work.replies === 1 ? '1 reply' : `${work.replies} replies`;
			lines.push(`${replies} being written. What has arrived is kept.`);
		}
		for (const job of work?.jobs ?? []) lines.push(JOBS[job] ?? 'A benchmark job');
		if (work && work.uploads > 0) {
			lines.push(
				work.uploads === 1
					? '1 file being processed. You will need to upload it again.'
					: `${work.uploads} files being processed. You will need to upload them again.`
			);
		}
		if (work?.served && stopsModel(update)) lines.push(`The served model, ${work.served}`);
	}
	if (unsaved) lines.push('Unsaved changes on this page');
	return lines;
}

/** Whether the served model stops too: a full restart takes everything down. */
export const stopsModel = (update: UpdateState) => update.stopsModel || update.effect === 'restart';
