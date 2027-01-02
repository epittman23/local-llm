import type { ChatModel } from '@/routes/chat/useModels';

/** What the Server page is serving, as the Run page needs it: `check` is /serve/check, `recorded` a run Live records. */
export type Serving = {
	running: boolean;
	/** False while the model is still loading. */
	ready: boolean;
	profile?: string | null;
	model?: string | null;
	/** A model started by hand and recorded: answering, though Server did not start it. */
	recorded?: boolean;
};

export type Target = 'local' | 'cloud';

/** The Workspace models a run can answer through: a connection's own models have no prompt or tools of their own. */
export const modelEntries = (models: ChatModel[]): ChatModel[] =>
	models.filter((m) => m.preset === true && Boolean(m.info?.base_model_id) && !m.info?.meta?.hidden);

/** Where an entry runs follows from its base: a serving profile's model is this machine's, any other a connection's. */
export const targetOf = (entry: ChatModel): Target => (entry.local ? 'local' : 'cloud');

/** Whether the entry's own model is the one being served; the model list can still name the one before a switch. */
export const isServed = (entry: ChatModel, serving: Serving): boolean => {
	if (!entry.local) return false;
	if (serving.running) return serving.profile === entry.local.profile || serving.model === entry.local.alias;
	return Boolean(serving.recorded) && entry.local.served;
};

/**
 * The entry a run opens on: the one being served, else another local one. Never
 * a cloud entry, which is paid for: with none local, nothing is chosen.
 */
export const defaultEntry = (entries: ChatModel[], serving: Serving): ChatModel | undefined =>
	entries.find((e) => isServed(e, serving)) ?? entries.find((e) => e.local);

export type Blocker = { title: string; why: string; profile?: string };

/** Why what is chosen cannot answer now, and the profile that would; null when it can. */
export const blockerOf = (bare: boolean, entry: ChatModel | undefined, serving: Serving): Blocker | null => {
	const loading = serving.running && !serving.ready;
	if (bare) {
		if (loading) return { title: 'The model is still loading', why: 'A run can start when it is ready.' };
		if (serving.running || serving.recorded) return null;
		return { title: 'No local model is served', why: 'A bare run goes straight to the served model.' };
	}
	if (!entry) return { title: 'No model entry is chosen', why: 'Choose the model entry that answers.' };
	if (!entry.local) return null;
	const { profile } = entry.local;
	if (isServed(entry, serving))
		return loading ? { title: `${entry.name} is still loading`, why: 'A run can start when it is ready.' } : null;
	const now = serving.running ? (serving.profile ?? serving.model) : null;
	return {
		title: now ? `${entry.name} is not the served model` : `${entry.name} is not served`,
		why: now
			? `Server is serving ${now}; this entry needs the ${profile} profile.`
			: `This entry needs the ${profile} profile.`,
		profile
	};
};
