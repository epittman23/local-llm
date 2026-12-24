import type { ModelReasoning } from '@/lib/apis/models';

/** What the server sends for a model with its thinking turned off. */
export const EFFORT_OFF = 'none';
/** What a cloud model is offered: its provider does not say which levels it honours (#1264, decision 3). */
const CLOUD: ModelReasoning = { known: true, levels: ['low', 'medium', 'high'], off: true };

const LABELS: Record<string, string> = { none: 'Off', off: 'Off', xhigh: 'Extra high' };
export const effortLabel = (value: string) =>
	LABELS[value] ?? (value ? value.charAt(0).toUpperCase() + value.slice(1) : value);

/** A model's controls: as reported, every level for a cloud model, or null when a local one has not said. */
export const controlsFor = (local: boolean, reported: ModelReasoning | undefined): ModelReasoning | null =>
	reported?.known ? reported : local || !reported ? null : CLOUD;

/**
 * The choices for the models a message goes to: the levels all of them honour,
 * Off first. Null while a model's controls are unknown, and empty when the
 * models share none; either way there is nothing to choose.
 */
export function effortChoices(controls: (ModelReasoning | null)[]): string[] | null {
	if (!controls.length || controls.includes(null)) return null;
	const [first, ...rest] = controls as ModelReasoning[];
	const levels = first.levels.filter((level) => rest.every((c) => c.levels.includes(level)));
	return [first, ...rest].every((c) => c.off) ? [EFFORT_OFF, ...levels] : levels;
}
