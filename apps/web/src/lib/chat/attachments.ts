import { toast } from 'sonner';
import type { SessionUser } from '@/lib/stores/authStore';
import { type ChatFile, type History, messagesList } from './history';

// What the chat input may attach and how (MessageInput.svelte, InputMenu,
// IntegrationsMenu, Commands/*), as pure rules.

type ModelLike = {
	id: string;
	info?: { meta?: { capabilities?: Record<string, boolean>; toolIds?: string[]; defaultFeatureIds?: string[] } };
};
export type Capability =
	'vision' | 'file_upload' | 'web_search' | 'image_generation' | 'code_interpreter' | 'citations';

/** Every selected model has the capability (a capability that is not set counts as present, as in the Svelte app). */
export function allCapable(selected: string[], models: ModelLike[], cap: Capability): boolean {
	return selected.every((id) => models.find((m) => m.id === id)?.info?.meta?.capabilities?.[cap] ?? true);
}

/** At least one selected model has the capability (unset counts as present). */
export function anyCapable(selected: string[], models: ModelLike[], cap: Capability): boolean {
	return selected.some((id) => models.find((m) => m.id === id)?.info?.meta?.capabilities?.[cap] ?? true);
}

const perm = (user: SessionUser | null, group: 'chat' | 'features', key: string, fallback: boolean) =>
	user?.role === 'admin' ||
	((user?.permissions as Record<string, Record<string, boolean | undefined>> | undefined)?.[group]?.[key] ?? fallback);

/** Whether the user may use a feature (`permissions.features.<key>`): an admin always, anyone else only when it is set. */
export const canUseFeature = (user: SessionUser | null, key: string) => perm(user, 'features', key, false);

export const canUploadFiles = (user: SessionUser | null) => perm(user, 'chat', 'file_upload', true);
export const canUploadWeb = (user: SessionUser | null) => perm(user, 'chat', 'web_upload', true);

export type FeatureButtons = { webSearch: boolean; imageGeneration: boolean; codeInterpreter: boolean };

/** Which feature switches the input shows: the server feature is on, the user may use it, and every selected model supports it. */
export function featureButtons(
	selected: string[],
	models: ModelLike[],
	user: SessionUser | null,
	features: Record<string, unknown>
): FeatureButtons {
	const show = (flag: string, permKey: string, cap: Capability) =>
		Boolean(features[flag]) && canUseFeature(user, permKey) && allCapable(selected, models, cap);
	return {
		webSearch: show('enable_web_search', 'web_search', 'web_search'),
		imageGeneration: show('enable_image_generation', 'image_generation', 'image_generation'),
		codeInterpreter: show('enable_code_interpreter', 'code_interpreter', 'code_interpreter')
	};
}

/** The tools and feature switches a single selected model starts with (Chat.svelte's setDefaults). */
export function modelDefaults(
	model: ModelLike | undefined,
	knownToolIds: string[],
	savedTools: string[] | undefined,
	buttons: FeatureButtons
) {
	const meta = model?.info?.meta;
	const toolIds = meta?.toolIds
		? [...new Set(meta.toolIds.filter((id) => knownToolIds.includes(id)))]
		: (savedTools ?? []);
	const on = (f: string) => Boolean(meta?.defaultFeatureIds?.includes(f));
	return {
		toolIds,
		webSearch: buttons.webSearch && meta?.capabilities?.web_search ? on('web_search') : null,
		imageGeneration: buttons.imageGeneration && meta?.capabilities?.image_generation ? on('image_generation') : null,
		codeInterpreter: buttons.codeInterpreter && meta?.capabilities?.code_interpreter ? on('code_interpreter') : null
	};
}

/**
 * What a chat with this one model starts with, every switch decided: the
 * model's own defaults, web search always on where the person asked for that,
 * and off where nothing says. The + button counts what differs from it.
 */
export function defaultSwitches(
	model: ModelLike | undefined,
	knownToolIds: string[],
	savedTools: string[] | undefined,
	buttons: FeatureButtons,
	webSearchAlways: boolean
): Switches {
	const d = modelDefaults(model, knownToolIds, savedTools, buttons);
	return {
		toolIds: d.toolIds,
		toggles: {
			webSearch: (webSearchAlways && buttons.webSearch) || Boolean(d.webSearch),
			imageGeneration: Boolean(d.imageGeneration),
			codeInterpreter: Boolean(d.codeInterpreter)
		}
	};
}

/** The feature switches and tools of a chat. */
export type Switches = {
	toggles: { webSearch: boolean; imageGeneration: boolean; codeInterpreter: boolean };
	toolIds: string[];
};
/** What a chat of several models starts with: nothing on. */
export const NO_SWITCHES: Switches = {
	toggles: { webSearch: false, imageGeneration: false, codeInterpreter: false },
	toolIds: []
};

/** How many switches and tools differ between two, on or off. */
export function switchesDiffer(a: Switches, b: Switches): number {
	const keys = Object.keys(a.toggles) as (keyof Switches['toggles'])[];
	return (
		keys.filter((k) => a.toggles[k] !== b.toggles[k]).length +
		a.toolIds.filter((id) => !b.toolIds.includes(id)).length +
		b.toolIds.filter((id) => !a.toolIds.includes(id)).length
	);
}

/**
 * Which of the ways a saved chat can have started its switches are nearest
 * to: its record does not say whether it began with one model or several, or
 * with web search always on, and one left as it began must count no change.
 */
export const nearestStart = (now: Switches, starts: Switches[]): Switches =>
	starts.reduce((best, s) => (switchesDiffer(now, s) < switchesDiffer(now, best) ? s : best));

export const isImageFile = (f: Pick<ChatFile, 'type' | 'content_type'>) =>
	f.type === 'image' || (f.content_type ?? '').startsWith('image/');

/**
 * The selected models that cannot read images, by name, when the message going
 * out (its files, or the conversation it continues) has an image and no image
 * is being generated: Chat.svelte warned about each at send, without stopping
 * it (#219).
 */
export function modelsWithoutVision(
	selected: string[],
	models: (ModelLike & { name?: string })[],
	files: Pick<ChatFile, 'type' | 'content_type'>[],
	imageGeneration: boolean
): string[] {
	if (imageGeneration || !files.some(isImageFile)) return [];
	return selected.flatMap((id) => {
		const model = models.find((m) => m.id === id);
		return model?.info?.meta?.capabilities?.vision === false ? [model.name ?? model.id] : [];
	});
}

/** Why an image was refused when no chosen model can read one, naming models from the picker that can. */
export function noVisionMessage(
	selected: string[],
	models: (ModelLike & { name?: string; info?: { meta?: { hidden?: boolean } } })[]
) {
	const able = models.filter((m) => !m.info?.meta?.hidden && anyCapable([m.id], models, 'vision'));
	if (!able.length) return 'None of your models can read images.';
	const names = able.slice(0, 3).map((m) => m.name ?? m.id);
	if (able.length > 3) names.push(`${able.length - 3} more`);
	const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
	return `The chosen ${selected.length > 1 ? 'models' : 'model'} cannot read images. ${list} can.`;
}

/** Shows Chat.svelte's send-time error for each model `modelsWithoutVision` names, the conversation so far included. */
export function warnModelsWithoutVision(
	selected: string[],
	models: (ModelLike & { name?: string })[],
	files: Pick<ChatFile, 'type' | 'content_type'>[],
	history: History,
	imageGeneration: boolean
) {
	const earlier = messagesList(history, history.currentId).flatMap((m) => m.files ?? []);
	for (const name of modelsWithoutVision(selected, models, [...files, ...earlier], imageGeneration))
		toast.error(`Model ${name} is not vision capable`);
}

/**
 * The size an uploaded image is scaled down to, or null to keep it: the
 * user's size if they turned compression on (for chats), capped by the
 * server's limit.
 */
export function imageTargetSize(
	settings: Record<string, any> | null,
	config: { file?: { image_compression?: { width?: number | null; height?: number | null } } } | null
): { width: number | null; height: number | null } | null {
	const cw = config?.file?.image_compression?.width ?? null;
	const ch = config?.file?.image_compression?.height ?? null;
	const userOn = Boolean(settings?.imageCompression);
	if (!userOn && !cw && !ch) return null;
	let width: number | null = userOn ? (settings?.imageCompressionSize?.width ?? null) : null;
	let height: number | null = userOn ? (settings?.imageCompressionSize?.height ?? null) : null;
	if (cw && (width === null || width > cw)) width = cw;
	if (ch && (height === null || height > ch)) height = ch;
	return width || height ? { width, height } : null;
}

/** A web address typed after `#`: offered as "attach this page". */
export const isUrl = (s: string) => /^https?:\/\/\S+\.\S+/.test(s.trim());

export type CommandTrigger = '/' | '#' | '@';

/** The command being typed at the cursor: `/prompt` only at the very start, `#` and `@` at any word start. */
export function commandAt(
	text: string,
	cursor: number
): { trigger: CommandTrigger; query: string; start: number } | null {
	const before = text.slice(0, cursor);
	const slash = /^\/(\S*)$/.exec(before);
	if (slash) return { trigger: '/', query: slash[1], start: 0 };
	const m = /(^|\s)([#@])(\S*)$/.exec(before);
	return m ? { trigger: m[2] as CommandTrigger, query: m[3], start: cursor - m[3].length - 1 } : null;
}

/** The text with the command at `start..cursor` replaced by `insert`. */
export const replaceCommand = (text: string, start: number, cursor: number, insert: string) =>
	text.slice(0, start) + insert + text.slice(cursor);

/** Fills the built-in `{{...}}` variables a prompt can use (the input's textVariableHandler). */
export function fillPromptVariables(text: string, vars: Record<string, unknown>): string {
	let out = text;
	for (const [k, v] of Object.entries(vars))
		if (v !== undefined && v !== null && v !== '') out = out.replaceAll(k, String(v));
	return out;
}

/** Replaces `{{name}}` / `{{name | type:...}}` with the values given; unknown names are left as they are. */
export const replaceInputVariables = (text: string, values: Record<string, unknown>) =>
	text.replace(/{{\s*([^|}]+)(?:\|[^}]*)?\s*}}/g, (match, name: string) =>
		Object.hasOwn(values, name.trim()) ? String(values[name.trim()]) : match
	);
