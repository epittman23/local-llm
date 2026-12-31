import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { canUseFeature } from '@/lib/access/features';
import { updateUserSettings } from '@/lib/apis/users';
import { useUserSettings } from '@/lib/settings/userSettings';
import {
	DEFAULT_KEYBINDINGS,
	eventToChord,
	formatChord,
	isConfigurableShortcut,
	type KeybindingsMap,
	type Shortcut,
	type ShortcutDefinition,
	shortcuts
} from '@/lib/shortcuts';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { KEYBINDINGS_KEY, SUPPORTED_SHORTCUTS, useKeybindings } from '@/lib/useShortcuts';
import { cn } from '@/lib/utils';
import { SavedNote, SettingRow, SettingSwitch, SettingsForm, SettingsSection, useSavedFlash } from '../controls';

/** A fixed shortcut's keys as the Svelte list shows them ('mod' is Ctrl, or ⌘ on a Mac). */
const fixedChord = (keys: string[]) =>
	formatChord(keys.map((k) => (k === 'mod' ? 'Cmd' : k === 'shift' ? 'Shift' : k === 'alt' ? 'Alt' : k)).join('+'));

/**
 * The Playground's own keys (#1031): handled in its text boxes, not app-wide,
 * so they are listed here and are not in the shortcut registry, which binds a
 * handler on the whole window for each of its keys.
 */
const PLAYGROUND_SHORTCUTS = [
	{ name: 'Run (Chat, Completions, Images)', keys: ['mod', 'Enter'] },
	{ name: 'Stop a run', keys: ['Escape'] }
];

/**
 * Ports Settings/Shortcuts.svelte: keyboard shortcuts on or off, and every
 * shortcut by category; a configurable one can be rebound by clicking it and
 * pressing the new keys (Escape cancels, Backspace clears), with a warning
 * when the keys are already taken. Lists only the shortcuts this app acts on.
 */
export default function Shortcuts() {
	const token = useAuthStore((s) => s.token) ?? '';
	const queryClient = useQueryClient();
	const { settings, update } = useUserSettings();
	const bindings = useKeybindings();
	const [recording, setRecording] = useState<Shortcut | null>(null);
	// The Playground is admin-only (lib/access/features.ts); its keys are listed only for who can open it (ACT-5).
	const playground = canUseFeature(
		'playground',
		useAuthStore((s) => s.user),
		useConfigStore((s) => s.config)
	);
	const enabled = (settings as { keyboardShortcuts?: boolean } | null)?.keyboardShortcuts ?? true;

	// Optimistic, as useUserSettings's save is: the keys show at once and the
	// cache goes back to what it held if the save is refused.
	const saveBindings = useMutation({
		mutationFn: (next: KeybindingsMap) => updateUserSettings(token, { keybindings: next }),
		onMutate: async (next) => {
			await queryClient.cancelQueries({ queryKey: KEYBINDINGS_KEY });
			const previous = queryClient.getQueryData(KEYBINDINGS_KEY);
			queryClient.setQueryData(KEYBINDINGS_KEY, next);
			return { previous, owner: useAuthStore.getState().user?.id };
		},
		onError: (e, _next, ctx) => {
			// Refused after another account signed in: the keys now shown are not this one's to undo.
			if (ctx && ctx.owner === useAuthStore.getState().user?.id)
				queryClient.setQueryData(KEYBINDINGS_KEY, ctx.previous);
			toast.error(`${e}`);
		},
		// Several saves can overlap, and a rollback to an older snapshot would
		// undo a later save that went through; the server's keys settle it.
		onSettled: () => queryClient.invalidateQueries({ queryKey: KEYBINDINGS_KEY })
	});
	const save = (next: KeybindingsMap) => saveBindings.mutate(next);

	const byCategory = Object.entries(shortcuts)
		.filter(
			([id, def]) =>
				SUPPORTED_SHORTCUTS.has(id as Shortcut) &&
				(!def!.setting || (settings as Record<string, unknown> | null)?.[def!.setting.id] === def!.setting.value)
		)
		.reduce<Record<string, [Shortcut, ShortcutDefinition][]>>((acc, [id, def]) => {
			(acc[def!.category] ??= []).push([id as Shortcut, def!]);
			return acc;
		}, {});

	const { isSaved, flash } = useSavedFlash();
	const conflictOf = (id: Shortcut, chord: string) =>
		(Object.entries(bindings) as [Shortcut, string][]).find(([other, c]) => other !== id && c === chord)?.[0] ?? null;

	return (
		<SettingsForm title="Keyboard" footer={false} savesAtOnce>
			<SettingsSection first>
				<SettingRow label="Keyboard Shortcuts" description="Use keyboard shortcuts across the app.">
					{(id) => (
						<span className="flex items-center gap-3">
							{isSaved('keyboardShortcuts') && <SavedNote />}
							<SettingSwitch
								labelledBy={id}
								checked={enabled}
								onChange={(v) =>
									void update({ keyboardShortcuts: v }).then(
										() => flash(['keyboardShortcuts']),
										(e) => toast.error(`${e?.message ?? e}`)
									)
								}
							/>
						</span>
					)}
				</SettingRow>
			</SettingsSection>
			{Object.entries(byCategory).map(([category, list]) => (
				<SettingsSection key={category} title={category}>
					{list.map(([id, def]) => {
						const configurable = isConfigurableShortcut(id);
						const chord = configurable ? bindings[id] : '';
						const conflict = configurable && chord ? conflictOf(id, chord) : null;
						return (
							<div key={id} className="flex items-center justify-between gap-3 text-xs">
								<span className="text-muted-foreground whitespace-pre-line" title={def.tooltip}>
									{def.name}
								</span>
								{configurable ? (
									<Button
										variant="outline"
										size="sm"
										className={cn(
											'min-w-16 font-mono',
											recording === id && 'border-brand',
											conflict && 'border-destructive text-destructive'
										)}
										type="button"
										aria-label={`Change shortcut for ${def.name}`}
										title={conflict ? `Also bound to ${shortcuts[conflict]?.name}` : undefined}
										onClick={() => setRecording(id)}
										onBlur={() => setRecording((r) => (r === id ? null : r))}
										onKeyDown={(e) => {
											if (recording !== id) return;
											e.preventDefault();
											e.stopPropagation();
											if (e.key === 'Escape') return setRecording(null);
											if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
												setRecording(null);
												return save({ ...bindings, [id]: '' });
											}
											const next = eventToChord(e.nativeEvent);
											if (!next) return;
											setRecording(null);
											save({ ...bindings, [id]: next });
										}}
									>
										{recording === id ? 'Press keys...' : chord ? formatChord(chord) : 'Not set'}
									</Button>
								) : (
									<span className="bg-muted/30 rounded-md px-2 py-0.5 font-mono">{fixedChord(def.keys)}</span>
								)}
							</div>
						);
					})}
				</SettingsSection>
			))}
			{playground && (
				<SettingsSection title="Playground">
					{PLAYGROUND_SHORTCUTS.map((s) => (
						<div key={s.name} className="flex items-center justify-between gap-3 text-xs">
							<span className="text-muted-foreground">{s.name}</span>
							<span className="bg-muted/30 rounded-md px-2 py-0.5 font-mono">{fixedChord(s.keys)}</span>
						</div>
					))}
				</SettingsSection>
			)}
			<div className="mt-4">
				<Button type="button" size="sm" variant="outline" onClick={() => save({ ...DEFAULT_KEYBINDINGS })}>
					Reset to defaults
				</Button>
			</div>
		</SettingsForm>
	);
}
