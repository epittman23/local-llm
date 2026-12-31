import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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

export function useUserSettings() {
	const token = useAuthStore((s) => s.token) ?? '';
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
		mutationFn: ({ ui }: { ui: UserUiSettings; previous: UserUiSettings }) => updateUserSettings(token, { ui }),
		// Optimistic: `saveWith` has shown it already. Stopping a load that was
		// under way can undo that, so it is set again.
		onMutate: async ({ ui }) => {
			await queryClient.cancelQueries({ queryKey: KEY });
			queryClient.setQueryData(KEY, ui);
		},
		onError: (_e, { previous }) => queryClient.setQueryData(KEY, previous),
		// Only the last of several reloads them: an earlier one would bring back
		// what the next save is about to change.
		onSettled: () =>
			queryClient.isMutating({ mutationKey: KEY }) === 1 ? queryClient.invalidateQueries({ queryKey: KEY }) : undefined
	});

	// The API replaces `ui` wholesale, so nothing is saved until the current
	// settings are known -- merging into a missing object would wipe them.
	const loaded = query.isSuccess;

	// Shown at once and built on what was last shown, not on the last render, so
	// several quick changes (a row moved three times) add up.
	const saveWith = (patch: SettingsPatch) => {
		const previous = queryClient.getQueryData<UserUiSettings>(KEY) ?? {};
		const ui = { ...previous, ...(typeof patch === 'function' ? patch(previous) : patch) };
		queryClient.setQueryData(KEY, ui);
		return save.mutateAsync({ ui, previous });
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
	const update = (patch: SettingsPatch) =>
		loaded ? saveWith(patch) : Promise.reject(new Error('Your settings have not loaded yet; nothing was saved.'));

	return { settings: query.data ?? null, pinnedModels, togglePinned, update };
}
