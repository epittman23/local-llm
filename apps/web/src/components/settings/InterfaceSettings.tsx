import { Minus, Plus } from 'lucide-react';
import { Fragment, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SavedNote, SettingRow, SettingSwitch, SettingsSection } from '@/components/settings/controls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { updateUserInfo } from '@/lib/apis/users';
import { useAuthStore } from '@/lib/stores/authStore';
import { getUserPosition } from '@/lib/utils/api-helpers';
import { normalizeAppFontFamily, setAppFontFamily, setTextScale } from '@/lib/utils/textScale';
import { type CompressionSize, FloatingActionsDialog, ImageCompressionDialog } from './InterfaceManageDialogs';
import {
	BACKGROUND_IMAGE_TYPES,
	type CycleDef,
	cycleState,
	type FloatingAction,
	type InterfaceValues,
	isInherited,
	isShown,
	ROWS,
	readSetting,
	type Section,
	type SettingsContext,
	type SwitchDef,
	settingPatch,
	stepTextScale
} from './interfaceSettingDefs';

/**
 * Ports common/InterfaceSettings.svelte: every interface preference, grouped
 * UI / Chat / Input / Canvas / Voice / File. Controlled: it shows `values`
 * and reports each change as a patch through `onChange`; the caller decides
 * what saving means. The rows are the table in interfaceSettingDefs.ts.
 *
 * `mode="defaults"` is the admin General tab editing DEFAULT_INTERFACE_SETTINGS:
 * nothing is applied to the page or checked against the browser. `mode="personal"`
 * (Phase 10) applies the UI scale and font as they change, asks for the
 * location and clipboard before turning those on, and marks a setting that is
 * only showing the admin default (`defaults`, not in `personal`) as inherited.
 *
 * The Svelte component's hidden "default model" and its exported `save()`
 * (used by nothing in this surface) are not ported.
 */
export function InterfaceSettings({
	values,
	onChange,
	mode,
	defaults = {},
	personal = {},
	isAdmin = false,
	canTemporaryChat = false,
	autocompleteEnabled = false,
	isSaved
}: {
	values: InterfaceValues;
	onChange: (patch: InterfaceValues) => void;
	mode: 'defaults' | 'personal';
	defaults?: InterfaceValues;
	personal?: InterfaceValues;
	isAdmin?: boolean;
	canTemporaryChat?: boolean;
	autocompleteEnabled?: boolean;
	/** Personal mode saves at once: true for a setting (its top-level key) that just saved, to say so beside it. */
	isSaved?: (key: string) => boolean;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const fileInput = useRef<HTMLInputElement>(null);
	const [scaleOpen, setScaleOpen] = useState(false);
	const [fontOpen, setFontOpen] = useState(false);
	const [showActions, setShowActions] = useState(false);
	const [showCompression, setShowCompression] = useState(false);
	const personalMode = mode === 'personal';
	const inherited = (key: string) => isInherited(mode, defaults, personal, key);
	const ctx: SettingsContext = { isAdmin, canTemporaryChat, autocompleteEnabled, values };
	const set = (key: string, value: unknown) => onChange(settingPatch(values, key, value));
	const saved = (key: string) => (isSaved?.(key.split('.')[0]) ? <SavedNote /> : null);

	const toggle = async (def: SwitchDef, on: boolean) => {
		if (personalMode && on && def.special === 'userLocation') {
			const position = await getUserPosition().catch((error) => {
				toast.error(error?.message ?? `${error}`);
				return null;
			});
			if (!position) return set(def.key, false);
			await updateUserInfo(token, { location: position });
			toast.success('User location successfully retrieved.');
		}
		if (personalMode && on && def.special === 'responseAutoCopy') {
			const granted = await navigator.clipboard.readText().then(
				() => true,
				() => false
			);
			if (!granted) {
				toast.error(
					'Clipboard write permission denied. Please check your browser settings to grant the necessary access.'
				);
				return set(def.key, false);
			}
		}
		set(def.key, on);
	};

	// UI scale and font: "Default" until someone opens the control; in personal
	// mode an inherited admin value also reads as Default.
	const textScale = readSetting<number | null>(values, 'textScale', null);
	const scaleIsDefault = textScale === null || (inherited('textScale') && !scaleOpen);
	const defaultScale = readSetting<number>(defaults, 'textScale', 1);
	const applyScale = (scale: number) => personalMode && setTextScale(scale);
	const setScale = (scale: number) => {
		applyScale(scale);
		set('textScale', scale);
	};

	const fontFamily = normalizeAppFontFamily(readSetting(values, 'fontFamily', '')) || null;
	const fontIsDefault = !fontOpen && (fontFamily === null || inherited('fontFamily'));
	const defaultFont = normalizeAppFontFamily(defaults.fontFamily) || null;
	const [fontInput, setFontInput] = useState<string | null>(null);
	const applyFont = (font: string | null) => personalMode && setAppFontFamily(font || defaultFont);

	const backgroundImageUrl = readSetting<string | null>(values, 'backgroundImageUrl', null);
	const pickBackground = (file: File | undefined) => {
		if (!file || !BACKGROUND_IMAGE_TYPES.includes(file.type)) {
			if (file) toast.error(`Unsupported File Type '${file.type}'.`);
			return;
		}
		const reader = new FileReader();
		reader.onload = () => set('backgroundImageUrl', `${reader.result}`);
		reader.readAsDataURL(file);
	};

	const renderSwitch = (def: SwitchDef) => {
		const on = readSetting<boolean>(values, def.key, def.fallback);
		const manage =
			(def.special === 'floatingActions' && on && (() => setShowActions(true))) ||
			(def.special === 'imageCompression' && on && (() => setShowCompression(true))) ||
			null;
		return (
			<SettingRow key={def.key} label={def.label} description={def.description}>
				{(id) => (
					<div className="flex items-center gap-3">
						{saved(def.key)}
						{manage && (
							<Button
								variant="ghost"
								size="xs"
								type="button"
								aria-label={
									def.special === 'floatingActions' ? 'Manage Floating Quick Actions' : 'Manage Image Compression'
								}
								onClick={manage}
							>
								Manage
							</Button>
						)}
						{/* COL-2: an inherited value is said in words, not by fading the switch. */}
						{inherited(def.key) && (
							<span id={`${id}-inherited`} className="text-foreground-muted text-caption">
								Admin default
							</span>
						)}
						<SettingSwitch
							checked={on}
							labelledBy={id}
							describedBy={inherited(def.key) ? `${id}-inherited` : undefined}
							onChange={(v) => toggle(def, v)}
						/>
					</div>
				)}
			</SettingRow>
		);
	};

	const renderCycle = (def: CycleDef) => {
		const { option, next } = cycleState(def, values);
		return (
			<SettingRow key={def.key} label={def.label} description={def.description}>
				{(id) => (
					<span className="flex items-center gap-3">
						{saved(def.key)}
						{/* Named "<setting> <value>": the name holds the value it shows (WCAG 2.5.3). */}
						<Button
							variant="ghost"
							size="xs"
							type="button"
							aria-labelledby={`${id} ${id}-value`}
							onClick={() => set(def.key, next)}
						>
							<span id={`${id}-value`}>{option.label}</span>
						</Button>
					</span>
				)}
			</SettingRow>
		);
	};

	const renderCustom = (id: 'textScale' | 'fontFamily' | 'backgroundImage') => {
		if (id === 'textScale') {
			return (
				<div key={id}>
					<SettingRow label="UI Scale" description="Set a local zoom level for the app interface.">
						<span className="flex items-center gap-3">
							{saved('textScale')}
							<Button
								variant="ghost"
								size="xs"
								type="button"
								aria-label={`UI Scale: ${scaleIsDefault ? 'Default' : `${textScale}x`}`}
								onClick={() => {
									if (scaleIsDefault) {
										if (textScale === null) set('textScale', defaultScale);
										setScaleOpen(true);
									} else {
										setScaleOpen(false);
										applyScale(defaultScale);
										set('textScale', null);
									}
								}}
							>
								{scaleIsDefault ? 'Default' : `${textScale}x`}
							</Button>
						</span>
					</SettingRow>
					{!scaleIsDefault && textScale !== null && (
						<div className="flex items-center gap-2 px-1 pt-1.5">
							<Button
								variant="ghost"
								size="icon-xs"
								type="button"
								aria-label="Decrease UI Scale"
								onClick={() => setScale(stepTextScale(textScale, -0.1))}
							>
								<Minus className="size-3.5" />
							</Button>
							<input
								className="flex-1"
								type="range"
								min={1}
								max={1.5}
								step={0.01}
								aria-label="UI Scale"
								value={textScale}
								onChange={(e) => {
									applyScale(Number(e.target.value));
									set('textScale', Number(e.target.value));
								}}
							/>
							<Button
								variant="ghost"
								size="icon-xs"
								type="button"
								aria-label="Increase UI Scale"
								onClick={() => setScale(stepTextScale(textScale, 0.1))}
							>
								<Plus className="size-3.5" />
							</Button>
						</div>
					)}
				</div>
			);
		}
		if (id === 'fontFamily') {
			return (
				<div key={id}>
					<SettingRow label="Font Family" description="Use a local font family for the app interface.">
						<span className="flex items-center gap-3">
							{saved('fontFamily')}
							<Button
								variant="ghost"
								size="xs"
								type="button"
								aria-label={`Font Family: ${fontIsDefault ? 'Default' : 'Custom'}`}
								onClick={() => {
									if (fontIsDefault) {
										const start = fontFamily ?? defaultFont;
										setFontInput(start ?? '');
										setFontOpen(true);
										applyFont(start);
									} else {
										setFontOpen(false);
										setFontInput(null);
										applyFont(null);
										set('fontFamily', null);
									}
								}}
							>
								{fontIsDefault ? 'Default' : 'Custom'}
							</Button>
						</span>
					</SettingRow>
					{!fontIsDefault && (
						<Input
							className="mt-1.5"
							type="text"
							aria-label="Font Family name"
							placeholder="Aptos"
							value={fontInput ?? fontFamily ?? ''}
							onChange={(e) => {
								const font = normalizeAppFontFamily(e.target.value) || null;
								setFontInput(e.target.value);
								applyFont(font);
								// Committed as it is typed, not on blur: Enter saves the form
								// before any blur, and saved the font as it was (#261). Kept
								// open, so clearing the box mid-edit does not hide it.
								setFontOpen(true);
								set('fontFamily', font);
							}}
						/>
					)}
				</div>
			);
		}
		return (
			<SettingRow
				key={id}
				label="Chat Background Image"
				description="Upload or reset the image shown behind chat content."
			>
				<Button
					variant="ghost"
					size="xs"
					type="button"
					aria-label={backgroundImageUrl ? 'Reset Chat Background Image' : 'Upload Chat Background Image'}
					onClick={() => (backgroundImageUrl ? set('backgroundImageUrl', null) : fileInput.current?.click())}
				>
					{backgroundImageUrl ? 'Reset' : 'Upload'}
				</Button>
			</SettingRow>
		);
	};

	return (
		<>
			<FloatingActionsDialog
				open={showActions}
				onOpenChange={setShowActions}
				value={readSetting<FloatingAction[] | null>(values, 'floatingActionButtons', null)}
				onSave={(floatingActionButtons) => onChange({ floatingActionButtons })}
			/>
			<ImageCompressionDialog
				open={showCompression}
				onOpenChange={setShowCompression}
				value={readSetting<CompressionSize>(values, 'imageCompressionSize', { width: '', height: '' })}
				onSave={(imageCompressionSize) => onChange({ imageCompressionSize })}
			/>
			<input
				ref={fileInput}
				type="file"
				hidden
				accept="image/*"
				aria-label="Chat background image file"
				onChange={(e) => {
					pickBackground(e.target.files?.[0]);
					e.target.value = '';
				}}
			/>
			{(Object.keys(ROWS) as Section[])
				// A section whose rows are all for unported features is left out.
				.filter((section) => ROWS[section].some((row) => isShown(row, ctx)))
				.map((section, i) => (
					<SettingsSection key={section} title={section} first={i === 0}>
						{ROWS[section]
							.filter((row) => isShown(row, ctx))
							.map((row) => (
								<Fragment key={row.kind === 'custom' ? row.id : row.key}>
									{row.kind === 'custom'
										? renderCustom(row.id)
										: row.kind === 'cycle'
											? renderCycle(row)
											: renderSwitch(row)}
								</Fragment>
							))}
					</SettingsSection>
				))}
		</>
	);
}
