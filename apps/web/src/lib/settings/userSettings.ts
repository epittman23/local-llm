import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getUserSettings, updateUserSettings } from '@/lib/apis/users';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';

// A small slice of the SvelteKit app's `settings` store: the user's saved UI
// settings (`GET /users/user/settings` -> { ui: {...} }), read through TanStack
// Query instead of a global writable. Only what a ported surface reads is
// typed; the object round-trips whole, because saving replaces `ui` outright
// (the API takes `{ ui: <everything> }`, so dropping unknown keys here would
// delete settings this app doesn't know about).
export type UserUiSettings = { pinnedModels?: string[]; [key: string]: unknown };
type SettingsPatch = UserUiSettings | ((current: UserUiSettings) => UserUiSettings);

/**
 * Models shown in the sidebar. A user who has never pinned or unpinned follows
 * the admin's `default_pinned_models` (a comma-separated string), so changing
 * that default keeps reaching them; the moment they pin anything, their own list
 * (even an empty one) takes over.
 */
export function resolvePinnedModels(
	settings: UserUiSettings | null | undefined,
	defaultPinned: string | null | undefined
): string[] {
	return settings?.pinnedModels === undefined
		? (defaultPinned ?? '').split(',').filter((id) => id)
		: settings.pinnedModels;
}

const KEY = ['user-settings'];
const NOT_LOADED = 'Your settings have not loaded yet; nothing was saved.';

/**
 * What the server last held, and the changes not yet saved. A change waits as
 * itself, not as a copy of every setting: when one fails, only that one is
 * undone, and the ones after it neither bring it back nor are lost with it.
 * It belongs to one account: a save still under way when another signs in sends
 * only its own account's settings, and leaves those then on screen alone.
 */
type Queue = { owner: string | undefined; confirmed: UserUiSettings; waiting: Change[] };
type Change = { patch: SettingsPatch; queue: Queue };
const signedIn = () => useAuthStore.getState().user?.id;
const queues = new WeakMap<QueryClient, Queue>();
function queueOf(client: QueryClient, owner: string | undefined): Queue {
	let queue = queues.get(client);
	if (!queue || queue.owner !== owner) {
		queue = { owner, confirmed: {}, waiting: [] };
		queues.set(client, queue);
	}
	return queue;
}
const applied = (ui: UserUiSettings, patch: SettingsPatch): UserUiSettings => ({
	...ui,
	...(typeof patch === 'function' ? patch(ui) : patch)
});
/** Shows the settings with every waiting change made, so several quick ones add up. */
function showChanges(client: QueryClient, { owner, confirmed, waiting }: Queue) {
	if (owner !== signedIn()) return;
	client.setQueryData(
		KEY,
		waiting.reduce((ui, { patch }) => applied(ui, patch), confirmed)
	);
}

export function useUserSettings() {
	const token = useAuthStore((s) => s.token) ?? '';
	// Whose settings these are, read with the token: a change made as the session ends is still theirs.
	const owner = useAuthStore((s) => s.user?.id);
	const defaultPinned = useConfigStore((s) => s.config?.default_pinned_models);
	const queryClient = useQueryClient();

	const query = useQuery({
		queryKey: KEY,
		enabled: Boolean(token),
		// A failed load throws (the helper rethrows network errors and error
		// bodies), leaving `isSuccess` false; `null` is a user with no settings yet.
		queryFn: async () => ((await getUserSettings(token))?.ui ?? {}) as UserUiSettings
	});
	const pinnedModels = resolvePinnedModels(query.data, defaultPinned);

	const save = useMutation({
		// Saves go out one at a time, since each sends every setting: two at once
		// could land in the wrong order (several quick moves of a sidebar row).
		mutationKey: KEY,
		scope: { id: 'user-settings' },
		mutationFn: async ({ patch, queue }: Change) => {
			const ui = applied(queue.confirmed, patch);
			await updateUserSettings(token, { ui });
			queue.confirmed = ui;
		},
		// Optimistic: `saveWith` has shown it already. Stopping a load that was
		// under way can undo that, so it is shown again.
		onMutate: async ({ queue }) => {
			if (queue.owner !== signedIn()) return;
			await queryClient.cancelQueries({ queryKey: KEY });
			showChanges(queryClient, queue);
		},
		onSettled: (_d, _e, change) => {
			const { queue } = change;
			queue.waiting = queue.waiting.filter((c) => c !== change);
			showChanges(queryClient, queue);
			// Only the last of several reloads them: an earlier one would bring back
			// what the next save is about to change.
			return queue.waiting.length || queue.owner !== signedIn()
				? undefined
				: queryClient.invalidateQueries({ queryKey: KEY });
		}
	});

	// The API replaces `ui` wholesale, so nothing is saved until the current
	// settings are known -- merging into a missing object would wipe them.
	const loaded = query.isSuccess;

	const saveWith = (patch: SettingsPatch) => {
		const held = queryClient.getQueryData<UserUiSettings>(KEY);
		const now = signedIn();
		if (!held || (now !== undefined && now !== owner)) return Promise.reject(new Error(NOT_LOADED));
		const queue = queueOf(queryClient, owner);
		if (!queue.waiting.length) queue.confirmed = held;
		const change = { patch, queue };
		queue.waiting.push(change);
		showChanges(queryClient, queue);
		return save.mutateAsync(change);
	};

	const togglePinned = (modelId: string) => {
		if (!loaded) return;
		// A failed save puts the pin back, which is what it always showed.
		void saveWith({
			pinnedModels: pinnedModels.includes(modelId)
				? pinnedModels.filter((id) => id !== modelId)
				: [...pinnedModels, modelId]
		}).catch(() => {});
	};

	/**
	 * Merges `patch` into the saved settings (the whole `ui` object is sent, as
	 * the API requires). A patch that changes a saved value rather than
	 * replacing it is a function of the settings as they are now.
	 */
	const update = (patch: SettingsPatch) => (loaded ? saveWith(patch) : Promise.reject(new Error(NOT_LOADED)));

	return { settings: query.data ?? null, pinnedModels, togglePinned, update };
}
