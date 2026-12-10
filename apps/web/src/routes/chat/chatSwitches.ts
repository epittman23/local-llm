import type { Toggles } from './InputMenus';

/**
 * The Tools menu's switches as a chat's record keeps them (`chat.features`,
 * `chat.tool_ids`, beside its `models` and `params`), so a chat opened again
 * comes back with the switches it was left with instead of its model's
 * defaults. The names follow the request's own `features` and `tool_ids`.
 */
export type SavedSwitches = {
	features: { web_search: boolean; image_generation: boolean; code_interpreter: boolean };
	tool_ids: string[];
};

/** What to write into a chat's record for these switches. */
export function switchesRecord(toggles: Toggles, toolIds: string[]): SavedSwitches {
	return {
		features: {
			web_search: toggles.webSearch,
			image_generation: toggles.imageGeneration,
			code_interpreter: toggles.codeInterpreter
		},
		tool_ids: [...toolIds]
	};
}

/** The switches a chat's record keeps, or null when it has none (a chat saved before they were). */
export function savedSwitches(content: unknown): { toggles: Toggles; toolIds: string[] } | null {
	const c = (content ?? {}) as { features?: unknown; tool_ids?: unknown };
	if (!c.features || typeof c.features !== 'object') return null;
	const f = c.features as Record<string, unknown>;
	return {
		toggles: {
			webSearch: f.web_search === true,
			imageGeneration: f.image_generation === true,
			codeInterpreter: f.code_interpreter === true
		},
		toolIds: Array.isArray(c.tool_ids) ? c.tool_ids.filter((t): t is string => typeof t === 'string') : []
	};
}
