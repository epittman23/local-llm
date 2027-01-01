import { create } from 'zustand';
import type { RunningWork } from '@/lib/apis/running';
import { hasDrafts } from '@/lib/chat/drafts';
import { unsavedWork } from '@/lib/ui/unsavedWork';

/** The desktop app's update, as apps/desktop/src/updates.ts sends it. */
export type UpdateState = {
	/** `updated`: one was applied, and this window still shows the page from before. */
	status: 'none' | 'available' | 'applying' | 'failed' | 'updated';
	/** Names this offer; the app acts only on the one it last sent. */
	offer: number;
	/** What applying it takes: `page` reloads, `backend` restarts the server process, `restart` everything. */
	effect: 'none' | 'desktop' | 'page' | 'backend' | 'restart' | 'blocked';
	stopsModel: boolean;
	desktop: boolean;
	/** Built and waiting: the page that asked looks once more at what is running, then applies it. */
	built?: boolean;
	/** Another app window is open. */
	otherWindows?: boolean;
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
	prescreen: 'A pre-screen',
	retrieval: 'A retrieval run'
};

/**
 * What applying `update` ends or loses, one line each; empty when it can go
 * ahead unasked. `work` is null when the server could not say. A page keeps
 * its unsaved work through an update, since it then waits to be reloaded; only
 * a full restart closes it.
 */
export function whatUpdatingEnds(update: UpdateState, work: RunningWork | null): string[] {
	if (update.effect === 'page') return [];
	const lines: string[] = [];
	// After a failure that left no server, nothing is running on it.
	if (!update.needsRestart) {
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
	if (!restartsAll(update)) return [...lines, ...unsavedWork(true)];
	lines.push(...unsavedWork());
	if (hasDrafts()) lines.push('Messages you have typed but not sent');
	if (update.otherWindows) lines.push('Anything unsaved in your other local-llm windows');
	return lines;
}

/** What someone agreed to end: the lines they read, and the work those were made from. */
export type Agreed = { ends: string[]; work: RunningWork | null };

/** Whether updating now would end more than that; fewer replies or uploads than agreed to is not more. */
export function endsMore(update: UpdateState, work: RunningWork | null, agreed: Agreed): boolean {
	const beyond = (now: number, before = 0) => (now > before ? now : 0);
	const since = work && {
		...work,
		replies: beyond(work.replies, agreed.work?.replies),
		uploads: beyond(work.uploads, agreed.work?.uploads)
	};
	return whatUpdatingEnds(update, since).some((line) => !agreed.ends.includes(line));
}

/** Whether applying it closes the app and opens it again. */
const restartsAll = (update: UpdateState) => update.effect === 'restart' || update.needsRestart === true;

/** Whether the served model stops too: a full restart takes everything down. */
export const stopsModel = (update: UpdateState) => update.stopsModel || update.effect === 'restart';
