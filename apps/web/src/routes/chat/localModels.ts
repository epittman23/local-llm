import type { ChatModel } from './useModels';

/** A local model the local connection does not list now: chosen, it offers to serve it (#1240). */
export const notServed = (m: ChatModel) => Boolean(m.local && !m.local.served);

/**
 * The picker's two groups, in the list's own order (decision 5 of
 * docs/plans/local-models-in-picker.md): Cloud is every model that is not a
 * serving profile's, Local the rest.
 */
export function groupModels(models: ChatModel[]): { cloud: ChatModel[]; local: ChatModel[] } {
	return {
		cloud: models.filter((m) => !m.local),
		local: models.filter((m) => m.local)
	};
}
