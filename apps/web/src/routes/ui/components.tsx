import {
	ArrowDownIcon,
	ChevronDownIcon,
	CircleAlertIcon,
	CircleCheckIcon,
	CopyIcon,
	EllipsisIcon,
	GlobeIcon,
	Loader2Icon,
	LockIcon,
	MessageSquareIcon,
	PencilIcon,
	PlusIcon,
	RotateCwIcon,
	SearchIcon,
	SquarePenIcon,
	Trash2Icon,
	TriangleAlertIcon
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { toast } from 'sonner';
import { ContextBreakdown, ContextMeter } from '@/components/chat/ContextMeter';
import { Markdown } from '@/components/chat/markdown/Markdown';
import { PlanList } from '@/components/chat/PlanList';
import { ReplyOrb, ReplySteps } from '@/components/chat/ReplySteps';
import { toastFailure } from '@/components/common/failureToast';
import { Gone } from '@/components/common/Gone';
import { ListEmptyState } from '@/components/common/ListChrome';
import { LoadFailed } from '@/components/common/LoadFailed';
import { UpdateNoticeCard } from '@/components/layout/UpdateNotice';
import { SETTINGS_PANEL_ID, SettingsNav, settingsTabId } from '@/components/settings/SettingsNav';
import type { SettingsTab } from '@/components/settings/settingsTabs';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger
} from '@/components/ui/alert-dialog';
import { AppMark } from '@/components/ui/app-mark';
import { ProfileAvatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger
} from '@/components/ui/dialog';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { ImageButton } from '@/components/ui/image-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RowButton } from '@/components/ui/row-button';
import { SaveBar } from '@/components/ui/save-bar';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LineTextarea, Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ServerUnreachableError } from '@/lib/apis/errors';
import { parseContextReading } from '@/lib/chat/contextMeter';
import type { History, Message } from '@/lib/chat/history';
import { parseSubagents } from '@/lib/chat/subagents';
import { parsePlan } from '@/lib/chat/tasks';
import { NO_UPDATE, type UpdateState } from '@/lib/desktop/updates';
import { THEMES, type ThemeId } from '@/lib/theme';
import { useUnsavedChanges } from '@/lib/ui/useUnsavedChanges';
import { SubTabs } from '@/routes/admin/AdminLayout';
import { AgentsList } from '@/routes/chat/AgentsList';
import { ChatInput } from '@/routes/chat/ChatInput';
import { ResponseMessage } from '@/routes/chat/ChatMessages';
import { ComposerSheet } from '@/routes/chat/ComposerSheet';
import { EffortMenuView } from '@/routes/chat/EffortMenu';
import { ErrorReply } from '@/routes/chat/ErrorReply';
import { AddMenu, useAttach } from '@/routes/chat/InputMenus';
import { ModelList } from '@/routes/chat/ModelSelector';
import { SubagentBanner } from '@/routes/chat/SubagentBanner';
import type { ChatModel } from '@/routes/chat/useModels';
import {
	ChartDemo,
	CompositeFieldDemo,
	ConnectionUrlDemo,
	DisclosureDemo,
	OpeningTableDemo,
	SliderColourDemo,
	StatusNoticeDemo,
	TallDialogDemo
} from './adminDemos';
import { OutcomeBadgesDemo, SparklineTileDemo, StickyTableDemo, WorkflowTabsDemo } from './benchmarksDemos';
import { ChatSidebarDemo } from './chatSidebarDemo';
import { CustomizeSidebarDemo } from './customizeSidebarDemo';
import { FilesTabDemo } from './filesDemo';
import { DayGridDemo, HighlightDemo, TimeGridDemo, ToolbarDemo, WeekdayTogglesDemo } from './notesDemos';
import { Example, Field, PageHeader, Panel, Section } from './parts';
import {
	CodeEditorFieldDemo,
	FailedRowDemo,
	ListMatchCountDemo,
	ListUpdatingDemo,
	RowStateDemo
} from './workspaceDemos';

// The second half of /ui: the shared components (components/ui) under the
// standard, and the patterns built from them. Every name and figure is
// invented (demo-a, example00a1, round numbers) so nothing here reads as a
// measurement; the kinds of thing are the ones this app holds.

type Status = 'success' | 'warning' | 'danger' | 'neutral';

const STATUS_BADGE: Record<
	Status,
	{ icon: typeof CircleCheckIcon | null; variant: 'success' | 'warning' | 'danger' | 'secondary' }
> = {
	success: { icon: CircleCheckIcon, variant: 'success' },
	warning: { icon: TriangleAlertIcon, variant: 'warning' },
	danger: { icon: CircleAlertIcon, variant: 'danger' },
	neutral: { icon: null, variant: 'secondary' }
};

const NOTHING = () => {};

function ComposerSheetDemo() {
	const allowed = { canUpload: true, canWeb: true, notesEnabled: true };
	const attach = useAttach({ ...allowed, onFiles: NOTHING, onWeb: NOTHING, onItem: NOTHING });
	const [toggles, setToggles] = useState({ webSearch: true, imageGeneration: false, codeInterpreter: false });
	const [toolIds, setToolIds] = useState<string[]>([]);
	return (
		<>
			{attach.elements}
			<ComposerSheet
				attach={attach}
				allowed={allowed}
				tools={{
					tools: [{ id: 'calc', name: 'Calculator' }],
					toolIds,
					onToolIds: setToolIds,
					buttons: { webSearch: true, imageGeneration: false, codeInterpreter: true },
					toggles,
					onToggles: setToggles,
					defaults: { toolIds: [], toggles: { webSearch: true, imageGeneration: false, codeInterpreter: false } }
				}}
				effort={{ models: [], value: undefined, onChange: NOTHING }}
			/>
		</>
	);
}

/** The real box with a sample model; nothing is sent. */
function MessageBoxDemo() {
	const allowed = { canUpload: true, canWeb: true, notesEnabled: true };
	const attach = useAttach({ ...allowed, onFiles: NOTHING, onWeb: NOTHING, onItem: NOTHING });
	const [toggles, setToggles] = useState({ webSearch: true, imageGeneration: false, codeInterpreter: true });
	const [toolIds, setToolIds] = useState<string[]>([]);
	return (
		<>
			{attach.elements}
			<ChatInput
				onSubmit={() => false}
				onStop={NOTHING}
				generating={false}
				queued={[]}
				onRemoveQueued={NOTHING}
				add={
					<AddMenu
						attach={attach}
						allowed={allowed}
						tools={{
							tools: [{ id: 'calc', name: 'Calculator' }],
							toolIds,
							onToolIds: setToolIds,
							buttons: { webSearch: true, imageGeneration: false, codeInterpreter: true },
							toggles,
							onToggles: setToggles,
							defaults: { toolIds: [], toggles: { webSearch: true, imageGeneration: false, codeInterpreter: true } }
						}}
					/>
				}
				below={
					<>
						<ContextMeter reading={SAMPLE_CONTEXT[0] ?? null} onOpen={NOTHING} />
						<EffortDemo choices={['low', 'medium', 'high']} start="medium" />
					</>
				}
			/>
		</>
	);
}

function EffortDemo({ choices, start }: { choices: string[]; start?: string }) {
	const [value, setValue] = useState(start);
	return <EffortMenuView choices={choices} value={value} onChange={setValue} />;
}

/** COL-3, DAT-3: a status is the shared Badge's status variant, a word with an icon. Never the colour alone. */
export function StatusBadge({ status, children }: { status: Status; children: string }) {
	const { icon: Icon, variant } = STATUS_BADGE[status];
	return (
		<Badge variant={variant}>
			{Icon && <Icon aria-hidden data-icon="inline-start" />}
			{children}
		</Badge>
	);
}

export function ActionsSection() {
	const [saving, setSaving] = useState(false);
	const [openRow, setOpenRow] = useState('a');
	const timer = useRef<number | undefined>(undefined);
	useEffect(() => () => window.clearTimeout(timer.current), []);
	const save = () => {
		setSaving(true);
		timer.current = window.setTimeout(() => {
			setSaving(false);
			toast.success('Profile saved');
		}, 900);
	};
	return (
		<Section
			id="actions"
			title="Actions"
			lead="A view has one filled button: the thing you most likely came to do. Everything else is quieter. A button's label says what will happen, and the confirmation that follows uses the same word."
			rules={[
				'ACT-1',
				'ACT-2',
				'ACT-4',
				'ACT-5',
				'ACT-6',
				'ACT-7',
				'ACT-8',
				'A11Y-1',
				'FBK-3',
				'COL-4',
				'COL-5',
				'SHP-2'
			]}
		>
			<Example
				title="The five kinds"
				note="Primary, secondary, quiet, destructive and link. Press Tab to see the focus indicator: the same 2 px chalk-blue outline on every control in the app."
			>
				<div className="flex flex-wrap items-center gap-3">
					<Button>Start serving</Button>
					<Button variant="outline">Edit profile</Button>
					<Button variant="ghost">Cancel</Button>
					<Button variant="destructive">Delete profile</Button>
					<Button variant="link">View the log</Button>
				</div>
			</Example>
			<Example
				title="Floating over content"
				note="A control that floats over what scrolls under it, like the chat's jump to latest, is the floating button: an opaque surface-2 fill, the divider edge and the floating shadow, so the text under it never shows through."
			>
				<div className="bg-surface-1 border-border-divider relative h-28 overflow-hidden rounded-lg border p-3">
					<p className="text-foreground-muted text-body">
						The reply goes on below the fold, and the button stays readable over it. The reply goes on below the fold,
						and the button stays readable over it. The reply goes on below the fold, and the button stays readable over
						it.
					</p>
					<Button
						variant="floating"
						size="icon"
						aria-label="Jump to latest"
						className="absolute right-3 bottom-3 rounded-full"
						onClick={() => toast.success('Jumped to the latest message')}
					>
						<ArrowDownIcon />
					</Button>
				</div>
			</Example>
			<Example
				title="States"
				note="A busy button says what it is doing, shows a spinner and cannot be pressed twice. A disabled one is visibly unavailable but still readable, and the reason sits next to it."
			>
				<div className="flex flex-wrap items-center gap-3">
					<Button onClick={save} disabled={saving} aria-busy={saving}>
						{saving && <Loader2Icon aria-hidden className="animate-spin" />}
						{saving ? 'Saving…' : 'Save profile'}
					</Button>
					<Button disabled>Run tests</Button>
					<span className="text-foreground-muted text-dense">
						Nothing is being served, so there is nothing to test.
					</span>
				</div>
			</Example>
			<Example
				title="A chip"
				note="A value changed in place beside a name, such as a user's role: a secondary pill of size chip that opens its own menu. On touch it keeps its size and type, and an invisible layer around it takes the 44 px target."
			>
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-body">Ada Lovelace</span>
					<Button variant="secondary" size="chip" onClick={() => toast.success('Role menu opened')}>
						<span className="sr-only">Role: </span>
						User
						<ChevronDownIcon aria-hidden data-icon="inline-end" />
					</Button>
				</div>
			</Example>
			<Example
				title="Disabled switches"
				note="A disabled switch still shows whether it is on: its edge turns to a divider, and the on track or the off knob turns the disabled grey. The same happens inside a disabled fieldset, which is how a tab that saves at once holds its controls while a save is in flight."
			>
				<Panel className="flex max-w-[40rem] flex-col gap-4">
					<DemoSwitchRow
						id="ui-demo-switch-off"
						label="Image generation"
						help="Off on this install. Turn it on in Admin > Settings > Images."
						checked={false}
						disabled
					/>
					<DemoSwitchRow
						id="ui-demo-switch-on"
						label="Code interpreter"
						help="On for everyone. The server's configuration sets it, so it can't be changed here."
						checked
						disabled
					/>
					<fieldset disabled aria-busy className="flex flex-col gap-4 border-t pt-4">
						<legend className="sr-only">Connections, while a change saves</legend>
						<p className="text-foreground-muted flex items-center gap-2 text-dense">
							<Loader2Icon aria-hidden className="size-3.5 animate-spin" />
							Saving…
						</p>
						<DemoSwitchRow id="ui-demo-fieldset-on" label="OpenAI-compatible connections" checked />
						<DemoSwitchRow id="ui-demo-fieldset-off" label="Ollama" checked={false} />
					</fieldset>
				</Panel>
			</Example>
			<Example
				title="Icon buttons"
				note="An icon on its own always has a name: read by a screen reader, shown as a tooltip on hover and on focus."
			>
				<div className="flex flex-wrap items-center gap-2">
					{[
						{ label: 'Copy answer', icon: CopyIcon },
						{ label: 'Edit message', icon: PencilIcon },
						{ label: 'Try again', icon: RotateCwIcon }
					].map(({ label, icon: Icon }) => (
						<Tooltip key={label}>
							<TooltipTrigger asChild>
								<Button variant="ghost" size="icon" aria-label={label} onClick={() => toast.success(`${label}: done`)}>
									<Icon aria-hidden />
								</Button>
							</TooltipTrigger>
							<TooltipContent>{label}</TooltipContent>
						</Tooltip>
					))}
					<Button size="sm" variant="outline">
						<PlusIcon aria-hidden />
						Compact, for toolbars
					</Button>
				</div>
			</Example>
			<Example
				title="Rows and pictures"
				note="A whole row that opens something is a row button, not a stretched button: it takes the full width, highlights on hover and marks the open row. A picture you press to change it is an image button: the picture fills it, and an icon appears over it on hover and on focus. A model or person without a picture of its own shows its initials on surface-3 (the profile avatar), never a stock image. The rows' box keeps 4 px of room inside its edge, as a list that scrolls must, so the focus outline is never cut."
			>
				<div className="grid max-w-[40rem] gap-6 sm:grid-cols-[1fr_auto]">
					<div className="border-border flex flex-col gap-1 rounded-panel border p-1">
						{[
							{ id: 'a', name: 'demo-a', note: 'All layers on the GPU' },
							{ id: 'b', name: 'demo-b', note: '20 layers on the GPU' }
						].map((row) => (
							<RowButton
								key={row.id}
								aria-current={row.id === openRow ? 'true' : undefined}
								className="flex items-center gap-3 px-3 py-2"
								onClick={() => setOpenRow(row.id)}
							>
								<ProfileAvatar name={row.name} />
								<span className="min-w-0">
									<span className="font-strong block truncate">{row.name}</span>
									<span className="text-dense text-foreground-muted block truncate">{row.note}</span>
								</span>
							</RowButton>
						))}
					</div>
					<ImageButton
						shape="circle"
						aria-label="Change the profile picture"
						className="size-16 self-center"
						overlay={<PencilIcon />}
						onClick={() => toast.success('Choose a picture')}
					>
						<ProfileAvatar name="Ada Lovelace" className="text-title size-full" />
					</ImageButton>
				</div>
			</Example>
			<Example
				title="A toggle group"
				note="An automation's weekdays: each day is a button that stays pressed. A pressed one is the brand fill, an unpressed one the outline button, and a screen reader hears pressed or not pressed."
			>
				<WeekdayTogglesDemo />
			</Example>
		</Section>
	);
}

export function FormsSection() {
	const [name, setName] = useState('demo-a');
	const [context, setContext] = useState('8192');
	const [saved, setSaved] = useState({ name: 'demo-a', context: '8192' });
	// FRM-2: a field is judged once the person has left it or tried to save.
	const [contextChecked, setContextChecked] = useState(false);
	const [autoTitle, setAutoTitle] = useState(true);
	// FRM-4: the theme here is only the demo's own value; the page's theme is the switch at the top.
	const [theme, setTheme] = useState<ThemeId>('dark');
	const [shareWith, setShareWith] = useState('');
	const contextField = useRef<HTMLInputElement>(null);
	const dirty = name !== saved.name || context !== saved.context;
	const contextValid = /^\d+$/.test(context) && Number(context) >= 512 && Number(context) <= 32768;
	const contextError =
		contextChecked && !contextValid ? 'Enter a whole number of tokens between 512 and 32768.' : undefined;
	// FRM-3: leaving the page with unsaved changes asks first.
	const guard = useUnsavedChanges(dirty);
	return (
		<Section
			id="forms"
			title="Forms"
			lead="Every field has a visible edge, a label that stays put, and its help or its error directly underneath. A form either saves when you press Save and tells you while changes are pending, or applies each change at once and says so. Never both without saying."
			rules={['FRM-1', 'FRM-2', 'FRM-3', 'FRM-4', 'FRM-5', 'FRM-6', 'FBK-1', 'COL-6', 'ACT-5']}
		>
			<Example
				title="A form that saves on request"
				note="Change a value: the save bar at the bottom (the shared SaveBar) reports unsaved changes and offers to discard them, and leaving the page (a link, Back, a reload) asks 'Discard changes?' first: the shared useUnsavedChanges guard. Type 40000 as the context size and leave the field: the error replaces the help line in place (the shared FieldMessage), in words that say how to fix it. The checkbox's box is 16 px, but it answers a click across 40 by 32 px, and 44 by 44 on touch."
			>
				{guard.dialog}
				<Panel className="max-w-[40rem]">
					<form
						className="flex flex-col gap-4"
						onSubmit={(event) => {
							event.preventDefault();
							setContextChecked(true);
							if (!contextValid) {
								contextField.current?.focus();
								return;
							}
							setSaved({ name, context });
							toast.success('Profile saved');
						}}
						noValidate
					>
						<Field label="Profile name" help="Shown in the profile picker and recorded with every run.">
							{(props) => <Input {...props} value={name} onChange={(e) => setName(e.target.value)} />}
						</Field>
						<Field label="Context size, tokens" error={contextError} help="512 to 32768.">
							{(props) => (
								<Input
									{...props}
									ref={contextField}
									inputMode="numeric"
									value={context}
									onChange={(e) => setContext(e.target.value)}
									onBlur={() => setContextChecked(true)}
								/>
							)}
						</Field>
						<Field label="Offload" help="How much of the model runs on the GPU.">
							{(props) => (
								<Select defaultValue="partial">
									<SelectTrigger {...props} className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="full">All layers on the GPU</SelectItem>
										<SelectItem value="partial">20 layers on the GPU</SelectItem>
										<SelectItem value="none">CPU only</SelectItem>
									</SelectContent>
								</Select>
							)}
						</Field>
						<Field label="Notes" optional>
							{(props) => <Textarea {...props} placeholder="What this profile is for" rows={3} />}
						</Field>
						<Field
							label="First measured"
							optional
							help="A native control: it follows the dark theme because the page declares its colour scheme."
						>
							{(props) => <Input {...props} type="date" defaultValue="2026-10-24" className="w-48" />}
						</Field>
						<div className="flex items-center gap-2">
							<Checkbox id="ui-demo-mmap" defaultChecked />
							<Label htmlFor="ui-demo-mmap" className="text-body font-normal">
								Map the weights file into memory
							</Label>
						</div>
						<SaveBar
							dirty={dirty}
							saveLabel="Save profile"
							onDiscard={() => {
								setName(saved.name);
								setContext(saved.context);
								setContextChecked(false);
							}}
						/>
					</form>
				</Panel>
			</Example>
			<Example
				title="A name that may be long"
				note="A name field is one line that wraps and grows to show the whole name, however long (the shared LineTextarea). Enter does what it does in an input, and a pasted line break becomes a space."
			>
				<Panel className="max-w-[24rem]">
					<Field label="Tool name">
						{(props) => (
							<LineTextarea
								{...props}
								defaultValue="Regression diagnostics with residual plots, leverage, Cook's distance, variance inflation factors and a Breusch-Pagan test for heteroscedasticity"
							/>
						)}
					</Field>
				</Panel>
			</Example>
			<Example
				title="A folded group of settings"
				note="One full-width row: the group's name, an optional second line and count, and a chevron that turns. Opened, it grows inside a frame in the page's own scroller and comes into view; it never scrolls on its own."
			>
				<DisclosureDemo />
			</Example>
			<Example
				title="A URL with Test connection"
				note="It checks for http:// or https:// first, then says under the URL what it found: the model count in the success colour, or the server's reason in the danger colour with the field marked invalid. An edit clears the result."
			>
				<ConnectionUrlDemo />
			</Example>
			<Example
				title="A compact select"
				note="The shared Select at its compact height, for a toolbar or a dense row. Every list of choices is the shared Select, and a settings form passes it option elements through SettingSelect."
			>
				<Panel className="flex max-w-[40rem] flex-wrap items-end gap-6">
					<Field label="Shared Select, compact">
						{(props) => (
							<Select defaultValue="updated">
								<SelectTrigger {...props} size="sm" className="w-44">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="updated">Recently updated</SelectItem>
									<SelectItem value="name">Name</SelectItem>
								</SelectContent>
							</Select>
						)}
					</Field>
				</Panel>
			</Example>
			<Example
				title="A field with a button inside"
				note="A composite field: the box draws the field's edge, fill and keyboard focus, and the text field inside is the shared Input's bare variant, which draws none of them. Tab reaches the field, then the button that shows the value."
			>
				<Panel className="max-w-[40rem]">
					<CompositeFieldDemo />
				</Panel>
			</Example>
			<Example
				title="A number on a scale, and a colour"
				note="The shared Slider: drag, click the track, or use the arrow keys (Page Up and Down, Home and End for bigger moves), with the number beside it for an exact value. A disabled fieldset around it disables it, as it would a native range. A colour is the shared ColourInput, the browser's own picker in a field's edge and focus ring, with its hex beside it to type."
			>
				<Panel className="max-w-[40rem]">
					<SliderColourDemo />
				</Panel>
			</Example>
			<Example
				title="Two to five choices that apply at once"
				note="A segmented control: words with line icons, one radio group. Tab reaches the chosen segment, the arrow keys move and choose, and on a phone the segments share one row. It can also hold a required choice with nothing chosen yet, confirmed by a separate button, and a segment that cannot be chosen says why underneath."
			>
				<Panel className="flex max-w-[40rem] flex-col gap-6">
					<div className="flex flex-col gap-2">
						<Label id="ui-demo-theme-label" className="text-body font-strong">
							Theme
						</Label>
						<SegmentedControl
							aria-labelledby="ui-demo-theme-label"
							value={theme}
							onValueChange={setTheme}
							options={THEMES.map((t) => ({ value: t.id, label: t.label, icon: t.icon }))}
						/>
						<p className="text-foreground-muted text-dense" role="status">
							{THEMES.find((t) => t.id === theme)?.label}. Applied.
						</p>
					</div>
					<div className="flex flex-col gap-2">
						<Label id="ui-demo-share-label" className="text-body font-strong">
							Who can open the link
						</Label>
						<SegmentedControl
							aria-labelledby="ui-demo-share-label"
							aria-describedby="ui-demo-share-help"
							value={shareWith}
							onValueChange={setShareWith}
							options={[
								{ value: 'anyone', label: 'Anyone with the link', icon: GlobeIcon, disabled: true },
								{ value: 'me', label: 'Only me (signed in)', icon: LockIcon }
							]}
						/>
						<p id="ui-demo-share-help" className="text-foreground-muted text-dense">
							Your sharing permissions do not allow links that anyone can open.
						</p>
						<div>
							<Button disabled={!shareWith} onClick={() => toast.success('Link created and copied')}>
								Create and copy link
							</Button>
						</div>
					</div>
				</Panel>
			</Example>
			<Example
				title="A setting that applies at once"
				note="A switch is for a setting that takes effect immediately. Its label names the setting, not its current state, and the line below confirms what happened."
			>
				<Panel className="flex max-w-[40rem] items-start justify-between gap-6">
					<div>
						<Label htmlFor="ui-demo-titles" className="text-body font-strong">
							Name new chats automatically
						</Label>
						<p className="text-foreground-muted text-dense mt-1" role="status">
							{autoTitle ? 'On. Applied.' : 'Off. Applied.'}
						</p>
					</div>
					<Switch id="ui-demo-titles" checked={autoTitle} onCheckedChange={setAutoTitle} />
				</Panel>
			</Example>
		</Section>
	);
}

const RUNS = [
	{
		config: 'example00a1',
		profile: 'demo-a',
		status: 'success' as const,
		word: 'Passed',
		pass: 0.75,
		tps: 12.5,
		vram: 4000
	},
	{
		config: 'example00b2',
		profile: 'demo-b',
		status: 'warning' as const,
		word: 'Throttled',
		pass: 0.5,
		tps: 2.5,
		vram: 6000
	},
	{
		config: 'example00c3',
		profile: 'demo-c',
		status: 'danger' as const,
		word: 'Failed',
		pass: null,
		tps: null,
		vram: 2000
	}
];

export function DataSection() {
	return (
		<Section
			id="data"
			title="Tables and figures"
			lead="Numbers are right-aligned in tabular figures with one precision per column, the unit lives in the column heading, and a missing value is a dash, not a blank or a zero. Identifiers are monospaced and can be copied."
			rules={[
				'DAT-1',
				'DAT-2',
				'DAT-3',
				'DAT-4',
				'DAT-6',
				'DAT-7',
				'NAV-5',
				'TYP-6',
				'COL-2',
				'COL-8',
				'A11Y-2',
				'A11Y-4'
			]}
		>
			<Example
				title="A results table"
				note="On a narrow screen the table scrolls inside its own frame, a shadow marks the edge that hides columns, and Tab reaches the frame so the arrow keys scroll it. The page never scrolls sideways."
			>
				<div className="border-border overflow-hidden rounded-panel border">
					<Table aria-label="Runs" className="text-dense min-w-[38rem]">
						<TableHeader className="bg-surface-1">
							<TableRow>
								<TableHead scope="col">Configuration</TableHead>
								<TableHead scope="col">Profile</TableHead>
								<TableHead scope="col">Status</TableHead>
								<TableHead scope="col" className="text-right">
									Pass rate, %
								</TableHead>
								<TableHead scope="col" className="text-right">
									Generation, tokens/s
								</TableHead>
								<TableHead scope="col" className="text-right">
									Peak VRAM, MiB
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{RUNS.map((run) => (
								<TableRow key={run.config}>
									<TableCell>
										<span className="flex items-center gap-1">
											<code>{run.config}</code>
											<Button
												variant="ghost"
												size="icon-sm"
												aria-label={`Copy configuration ${run.config}`}
												onClick={() => toast.success('Configuration id copied')}
											>
												<CopyIcon aria-hidden />
											</Button>
										</span>
									</TableCell>
									<TableCell>{run.profile}</TableCell>
									<TableCell>
										<StatusBadge status={run.status}>{run.word}</StatusBadge>
									</TableCell>
									<TableCell className="text-right">{run.pass === null ? '–' : (run.pass * 100).toFixed(1)}</TableCell>
									<TableCell className="text-right">{run.tps === null ? '–' : run.tps.toFixed(1)}</TableCell>
									<TableCell className="text-right">{run.vram.toLocaleString('en-US')}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			</Example>
			<Example
				title="Status"
				note="Four meanings, each a word with an icon: the shared Badge's success, warning and danger variants, and secondary for a state that is neither good nor bad."
			>
				<div className="flex flex-wrap items-center gap-2">
					<StatusBadge status="success">Passed</StatusBadge>
					<StatusBadge status="warning">Throttled</StatusBadge>
					<StatusBadge status="danger">Failed</StatusBadge>
					<StatusBadge status="neutral">Not run</StatusBadge>
				</div>
			</Example>
			<Example
				title="Graded outcomes"
				note="A benchmark item's outcome is a status badge with one word per outcome, the same on Tests, Answers and Compare: passed in success; assert failed, error, timed out and no code in danger; skipped in secondary."
			>
				<OutcomeBadgesDemo />
			</Example>
			<Example
				title="A row's state"
				note="Off, Hidden and Read only are words on the row's first line, never a faded row. The switch is named for its row ('Enable Code reviewer'), not for its state, and its row's second line says what the thing is."
			>
				<Panel className="max-w-[40rem]">
					<RowStateDemo />
				</Panel>
			</Example>
			<Example
				title="A narrowed list's count"
				note="While a search narrows a list, the list says how many of the whole it shows ('2 of 6 prompts', the shared ListMatchCount); the tab keeps the whole count. Nothing matching says so and offers Clear search."
			>
				<ListMatchCountDemo />
			</Example>
			<Example
				title="A list while its next result loads"
				note="While a new search or page loads over the old result, the old list stays at full contrast and is marked busy, and the count's line says 'Updating…' until the new result arrives (DAT-2). A stale list is never faded (COL-2)."
			>
				<ListUpdatingDemo />
			</Example>
			<Example
				title="Rows that open, headings that sort"
				note="A click anywhere on a row opens it, except on a control in it; the name is a button, the keyboard's way in. A sortable heading is a button, and only the open sort's heading carries aria-sort."
			>
				<OpeningTableDemo />
			</Example>
			<Example
				title="A long table's headings"
				note="stickyHeader keeps the headings in view while the rows scroll inside a frame of at most maxHeight, and never taller than the area the page scrolls in, so its last rows never scroll the headings away; with stickyFirstColumn the first column stays too, and the corner heading above both. Rows hidden below make the named region a tab stop, and its focus ring is drawn above the sticky cells. A row that opens another page (Compare > Failures opens Answers) has its item as a link in brand blue, and a click anywhere on the row follows it."
			>
				<StickyTableDemo />
			</Example>
			<Example
				title="A chart"
				note="A legend names each line's colour, the y axis has a title and round ticks, and Show as table gives every value to the keyboard and to a screen reader. The tooltip opens away from the nearer edge."
			>
				<ChartDemo />
			</Example>
			<Example
				title="A key figure and its sparkline"
				note="A tile names one figure with its unit, says what it means on a line under it, and draws one series small: named by the tile, no legend or axis, role img with a summary of its range. Every value it draws is in a table on the same page."
			>
				<SparklineTileDemo />
			</Example>
			<Example
				title="A time grid"
				note="The calendar's week and day: each event is as tall as it is long, never under 24 px; two that overlap share the width; today's column is tinted and the now-line is the brand colour."
			>
				<TimeGridDemo />
			</Example>
		</Section>
	);
}

/** A few of Settings' tabs, for the vertical tab list's demo. */
const DEMO_SETTINGS_TABS: SettingsTab[] = [
	{ id: 'general', title: 'General', group: 'Basics', keywords: [] },
	{ id: 'interface', title: 'Interface', group: 'Basics', keywords: [] },
	{ id: 'data_controls', title: 'Data controls', group: 'Data', keywords: [] },
	{ id: 'admin:general', title: 'Server: General', group: 'System', keywords: [] },
	{ id: 'admin:connections', title: 'Server: Connections', group: 'System', keywords: [] }
];

/** Invented chats for the search demo. */
const DEMO_CHATS = [
	{ group: 'Today', titles: ['Variance of a sample mean', 'Plot residuals for demo-a'] },
	{ group: 'Previous 7 days', titles: ['Bootstrap confidence interval', 'Refactor the CSV reader'] }
];

/** The update notice's states. */
const UPDATE_DEMOS: Partial<UpdateState>[] = [
	{ status: 'available', effect: 'backend' },
	{ status: 'applying', effect: 'backend', step: 'Restarting the server' },
	{
		status: 'failed',
		effect: 'page',
		message: 'The interface did not build, so nothing was changed. The log shows why.'
	}
];

/** A labelled switch with its help line, for the disabled states (ACT-5). */
function DemoSwitchRow({
	id,
	label,
	help,
	checked,
	disabled
}: {
	id: string;
	label: string;
	help?: string;
	checked: boolean;
	disabled?: boolean;
}) {
	return (
		<div className="flex items-start justify-between gap-6">
			<div>
				<Label htmlFor={id} className="text-body font-strong">
					{label}
				</Label>
				{help && (
					<p id={`${id}-help`} className="text-foreground-muted mt-1 text-dense">
						{help}
					</p>
				)}
			</div>
			<Switch id={id} checked={checked} disabled={disabled} aria-describedby={help ? `${id}-help` : undefined} />
		</div>
	);
}

const DEMO_SUB_TABS = [
	{ id: 'overview', label: 'Overview', count: '12' },
	{ id: 'groups', label: 'Groups', count: '3' },
	{ id: 'permissions', label: 'Default permissions' }
];

export function NavigationSection() {
	const [settingsTab, setSettingsTab] = useState('general');
	// The sub-tabs demo opens its tabs by the address's hash, so the page neither moves nor leaves.
	const { hash } = useLocation();
	const subTab = DEMO_SUB_TABS.find((t) => hash === `#ui-subtab-${t.id}`)?.id ?? 'overview';
	const [picked, setPicked] = useState('demo-coder');
	const settingsTitle = DEMO_SETTINGS_TABS.find((t) => t.id === settingsTab)?.title ?? '';
	return (
		<Section
			id="navigation"
			title="Pages and navigation"
			lead="Every page opens the same way: its name, one sentence about what it is for, and its main action on the right. Sibling views are tabs, and the open tab is unmistakable. A list you choose from moves with the arrow keys."
			rules={['LAY-5', 'NAV-2', 'NAV-5', 'WRD-3']}
		>
			<Example
				title="The mark"
				note="local-llm's mark at its three sizes: 20, 24 and 32 px. Beside the name it is decorative; standing in for the name, it is named."
			>
				<div className="flex flex-wrap items-center gap-6">
					<AppMark size={20} />
					<AppMark size={24} />
					<AppMark size={32} />
					<span className="flex items-center gap-2">
						<AppMark size={24} />
						<span className="text-body font-title">local-llm</span>
					</span>
				</div>
			</Example>
			<Example
				title="Customize sidebar"
				note="A list a person puts in their own order: each row can be dragged, and its two buttons move it from the keyboard and on touch (NAV-5), keeping focus on them. A switch applies at once. What cannot change says so in words."
			>
				<CustomizeSidebarDemo />
			</Example>
			<Example
				title="Page header and tabs"
				note="A page that lists things may show how many there are as a secondary badge after its name: the whole count, which a filter does not change, read with its noun."
			>
				<Panel>
					<PageHeader
						as="h4"
						title="Knowledge"
						count={{ value: 3, noun: 'collections' }}
						description="Collections of files a model can search while it answers."
						action={
							<Button>
								<PlusIcon aria-hidden />
								New collection
							</Button>
						}
					/>
					<Tabs defaultValue="files" className="mt-6">
						<TabsList variant="line">
							<TabsTrigger value="files">Files</TabsTrigger>
							<TabsTrigger value="settings">Settings</TabsTrigger>
							<TabsTrigger value="history">History</TabsTrigger>
						</TabsList>
						<TabsContent value="files" className="text-foreground-muted pt-4">
							Three files, last changed today.
						</TabsContent>
						<TabsContent value="settings" className="text-foreground-muted pt-4">
							How files are split and searched.
						</TabsContent>
						<TabsContent value="history" className="text-foreground-muted pt-4">
							Every upload and deletion.
						</TabsContent>
					</Tabs>
				</Panel>
			</Example>
			<Example
				title="A section's sub-tabs"
				note="Admin > Users and Evaluations: a strip of links above the section's content, a navigation landmark named for its section, the open one marked as the current page, and counts as secondary badges. A strip too wide for the screen scrolls sideways, with a fade at the edge that hides more."
			>
				<Panel className="max-w-[40rem] px-0">
					<SubTabs
						label="Users sections"
						active={subTab}
						tabs={DEMO_SUB_TABS.map((t) => ({ ...t, to: `#ui-subtab-${t.id}` }))}
					/>
					<p className="text-foreground-muted px-4 pt-4">
						The {DEMO_SUB_TABS.find((t) => t.id === subTab)?.label} section.
					</p>
				</Panel>
			</Example>
			<Example
				title="A workflow's tabs and its status chip"
				note="Benchmarks: the tabs follow the workflow in groups, with a line between groups that a screen reader skips. The chip at the strip's end says what is running and links to its page, or says Nothing running and is not a link. On a narrow screen it wraps above the strip."
			>
				<Panel className="max-w-[60rem]">
					<WorkflowTabsDemo />
				</Panel>
			</Example>
			<Example
				title="A vertical tab list"
				note="Settings' tab list: one tab list in two halves, with group captions that a screen reader skips. Up, Down, Home and End move between tabs; Enter opens one. A name that repeats carries its half, so this General is read as Server: General."
			>
				<Panel className="grid max-w-[40rem] gap-4 sm:grid-cols-[14rem_1fr]">
					<SettingsNav tabs={DEMO_SETTINGS_TABS} selected={settingsTab} onSelect={setSettingsTab} className="px-0" />
					<div
						id={SETTINGS_PANEL_ID}
						role="tabpanel"
						aria-labelledby={settingsTabId(settingsTab)}
						className="text-foreground-muted"
					>
						The {settingsTitle} tab's settings.
					</div>
				</Panel>
			</Example>
			<Example
				title="A list you choose from by keyboard"
				note="Search: the field keeps focus while the arrow keys move the highlight, Enter opens the highlighted chat, and the first item is highlighted whenever the list fills."
			>
				<Panel className="max-w-[32rem]">
					<Command label="Search chats" className="gap-2">
						<CommandInput placeholder="Search chats" />
						<CommandList>
							<CommandEmpty>No chats match. Check the spelling, or search archived chats.</CommandEmpty>
							{DEMO_CHATS.map(({ group, titles }) => (
								<CommandGroup key={group} heading={group}>
									{titles.map((title) => (
										<CommandItem key={title} value={title} onSelect={() => toast.success(`Opened “${title}”`)}>
											<MessageSquareIcon aria-hidden className="text-foreground-muted" />
											<span className="truncate">{title}</span>
										</CommandItem>
									))}
								</CommandGroup>
							))}
						</CommandList>
					</Command>
				</Panel>
			</Example>
			<Example
				title="A toolbar"
				note="The note editor's formatting bar is one tab stop: Tab reaches the tool last used, the arrow keys, Home and End move between tools, and Escape returns to the text they act on. Each tool's Tip gives its name and its shortcut."
			>
				<ToolbarDemo />
			</Example>
			<Example
				title="A grid of days"
				note="The calendar's month and mini month are one tab stop: the arrow keys move a day or a week, Home and End go to the ends of the week, and moving past the edge pages the month."
			>
				<DayGridDemo />
			</Example>
			<Example
				title="The model picker's rows"
				note="Each row is left aligned: the model's name over a muted second line, its description or, for a workspace entry, the model it wraps in mono. The current one is checked. Cloud and Local are headed groups when both are present. A local model that is not being served is still listed and choosable, its row dimmed and its second line saying 'Not being served' in words; choosing it opens the dialog that offers to serve it. Ctrl+Shift+M opens the picker in a chat."
			>
				<Panel className="max-w-[32rem]">
					<ModelList
						models={DEMO_MODELS}
						value={picked}
						onPick={setPicked}
						onServe={(m) => toast.info(`In a chat, this opens “Serve it now?” for ${m.name}`)}
						extras={[]}
					/>
				</Panel>
			</Example>
		</Section>
	);
}

const DEMO_MODELS: ChatModel[] = [
	{
		id: 'demo-coder',
		name: 'Coder',
		info: {
			meta: { description: 'Writes, reviews and debugs code.' },
			base_model_id: 'qwen/qwen-2.5-coder-32b-instruct'
		}
	},
	{ id: 'demo-math', name: 'Math and statistics', info: { base_model_id: 'qwen/qwen3.6-27b' } },
	{
		id: 'demo-ling3',
		name: 'Ling 3 (local)',
		info: { base_model_id: 'ling-3.0-tiny' },
		local: { profile: 'ling3', alias: 'ling-3.0-tiny', served: true }
	},
	{
		id: 'demo-qwen4',
		name: 'Qwen 4 (local)',
		info: { base_model_id: 'qwen4-35b-a3b' },
		local: { profile: 'qwen4', alias: 'qwen4-35b-a3b', served: false }
	}
];

export function FeedbackSection() {
	return (
		<Section
			id="feedback"
			title="Feedback and overlays"
			lead="A message appears where the thing it is about is. A toast only confirms something that already finished; an error stays until you have dealt with it and says what to do. Escape closes the top layer only, and focus returns to what opened it."
			rules={['FBK-1', 'FBK-2', 'FBK-4', 'FBK-5', 'STA-4', 'COL-3', 'ACT-3', 'OVL-1', 'OVL-2', 'OVL-3', 'NAV-4']}
		>
			<Example
				title="Toasts"
				note="Success leaves on its own after four seconds. A failure stays, says what went wrong, and offers the next step. A failed request's toast is the shared toastFailure: the sentence says what failed, and the server's own words wait behind a closed Details."
			>
				<div className="flex flex-wrap gap-3">
					<Button variant="outline" onClick={() => toast.success('Copied to the clipboard')}>
						Show a confirmation
					</Button>
					<Button
						variant="outline"
						onClick={() =>
							toast.error('The file was not uploaded', {
								description: 'notes-2026.pdf is 62 MB. The limit is 50 MB.',
								duration: Number.POSITIVE_INFINITY,
								closeButton: true,
								action: { label: 'Choose another file', onClick: () => undefined }
							})
						}
					>
						Show a failure
					</Button>
					<Button
						variant="outline"
						onClick={() => toastFailure('Couldn’t save “Weekly summary”. Try again.', { detail: 'database is locked' })}
					>
						Show a save failure
					</Button>
				</div>
			</Example>
			<Example title="Inline message" note="A condition that lasts is stated in place, not in a toast.">
				<div className="border-warning/50 flex max-w-[40rem] items-start gap-3 rounded-panel border p-3" role="status">
					<TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-4 shrink-0" />
					<div>
						<p className="font-strong">The code sandbox is not running</p>
						<p className="text-foreground-muted text-dense mt-0.5">
							Run buttons are hidden until it starts. Start it with <code>make backend</code>.
						</p>
					</div>
				</div>
			</Example>
			<Example
				title="A lasting notice that offers something"
				note="The desktop app's update. At the top right, under the page's header, until it is used or dismissed. It moves nothing on the page. Pressing it acts, after a question when that would stop or lose something."
			>
				<div className="flex max-w-[40rem] flex-wrap items-start gap-3">
					{UPDATE_DEMOS.map((update) => (
						<UpdateNoticeCard
							key={`${update.status}-${update.message}`}
							update={{ ...NO_UPDATE, ...update }}
							onUpdate={() => toast.success('The update would start')}
							onDismiss={() => toast.success('Hidden until there is a newer change')}
							onOpenLog={() => toast.success('The log would open')}
						/>
					))}
				</div>
			</Example>
			<Example
				title="A section's state"
				note="At the top of the section it describes: an icon and a title in the status colour, what it means and what to do as sentences, one action, and the server's own words behind Details. It is not help text."
			>
				<StatusNoticeDemo />
			</Example>
			<Example
				title="A tall dialog"
				note="Never taller than the viewport less 1 rem each side: its fields scroll in DialogBody while its title and buttons stay in view. Try it at 390 px."
			>
				<TallDialogDemo />
			</Example>
			<Example
				title="Dialog, destructive confirmation and menu"
				note="Open each with the keyboard: focus moves inside, Escape closes it, and focus comes back to the button. The confirmation names the thing and the consequence, starts on Cancel, and its action is the danger colour."
			>
				<div className="flex flex-wrap gap-3">
					<Dialog>
						<DialogTrigger asChild>
							<Button variant="outline">Rename chat</Button>
						</DialogTrigger>
						<DialogContent className="sm:max-w-lg">
							<DialogHeader>
								<DialogTitle>Rename chat</DialogTitle>
								<DialogDescription>The name appears in the sidebar and in search.</DialogDescription>
							</DialogHeader>
							<Field label="Name">{(props) => <Input {...props} defaultValue="Variance walkthrough" />}</Field>
							<DialogFooter>
								<DialogClose asChild>
									<Button variant="ghost">Cancel</Button>
								</DialogClose>
								<DialogClose asChild>
									<Button onClick={() => toast.success('Chat renamed')}>Rename chat</Button>
								</DialogClose>
							</DialogFooter>
						</DialogContent>
					</Dialog>

					<AlertDialog>
						<AlertDialogTrigger asChild>
							<Button variant="destructive">
								<Trash2Icon aria-hidden />
								Delete collection
							</Button>
						</AlertDialogTrigger>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Delete “Course notes”?</AlertDialogTitle>
								<AlertDialogDescription>
									Its 3 files are removed from this app and from every model that searches them. This cannot be undone.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
								<AlertDialogAction variant="destructive" onClick={() => toast.success('Collection deleted')}>
									Delete collection
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>

					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button variant="outline" size="icon" aria-label="More actions for this chat">
								<EllipsisIcon aria-hidden />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start">
							<DropdownMenuItem>
								<PencilIcon aria-hidden />
								Rename
							</DropdownMenuItem>
							<DropdownMenuItem>
								<CopyIcon aria-hidden />
								Duplicate
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem variant="destructive">
								<Trash2Icon aria-hidden />
								Delete
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</Example>
		</Section>
	);
}

export function StatesSection() {
	const [state, setState] = useState<'loading' | 'empty' | 'searched' | 'filtered' | 'error'>('empty');
	return (
		<Section
			id="states"
			title="Loading, empty and failed"
			lead="Anything that shows data is designed four times: loading, empty, failed and full. An empty screen says what belongs there and offers the first step. A failure is never shown as an empty list or a zero."
			rules={['STA-1', 'STA-2', 'STA-3', 'STA-4', 'NAV-3']}
		>
			<Example title="One list, four states">
				<fieldset className="mb-3 flex flex-wrap gap-2">
					<legend className="sr-only">State to show</legend>
					{(
						[
							['loading', 'Loading'],
							['empty', 'Empty'],
							['searched', 'No results'],
							['filtered', 'Filtered out'],
							['error', 'Failed']
						] as const
					).map(([value, label]) => (
						<Button
							key={value}
							size="sm"
							variant={state === value ? 'secondary' : 'outline'}
							aria-pressed={state === value}
							onClick={() => setState(value)}
						>
							{label}
						</Button>
					))}
				</fieldset>
				<Panel className="flex min-h-56 max-w-[40rem] flex-col justify-center">
					{state === 'loading' && (
						<div aria-busy="true" className="flex flex-col gap-3">
							<p className="sr-only" role="status">
								Loading prompts
							</p>
							{[72, 56, 64].map((width) => (
								<div key={width} className="flex items-center gap-3">
									<div className="bg-surface-3 size-8 animate-pulse rounded-lg" />
									<div className="bg-surface-3 h-3 animate-pulse rounded" style={{ width: `${width}%` }} />
								</div>
							))}
						</div>
					)}
					{state !== 'loading' && state !== 'error' && (
						<ListEmptyState
							title="No prompts yet"
							description="A prompt is text you reuse. Save one and insert it from the + menu in a chat."
							action={
								<Button>
									<PlusIcon aria-hidden />
									New prompt
								</Button>
							}
							query={state === 'searched' ? 'regresion' : ''}
							filtered={state === 'filtered'}
							onClear={() => setState('empty')}
						/>
					)}
					{state === 'error' && <LoadFailed what="prompts" error={new ServerUnreachableError()} onRetry={() => {}} />}
				</Panel>
			</Example>
			<Example
				title="A row that failed"
				note="A failed upload stays in the list where it was: what failed, why in plain words, the server's text behind Details, and Retry and Dismiss. Dismiss alone when trying again cannot help. At 390 px the buttons wrap under the reason."
			>
				<Panel className="max-w-[40rem]">
					<FailedRowDemo />
				</Panel>
			</Example>
			<Example
				title="Something that no longer exists"
				note="A link to a deleted chat says so in place, keeps its address, and offers ways onward. It is for a definite answer that nothing is there; a failure to load offers to try again instead."
			>
				<Panel className="max-w-[40rem]">
					<Gone
						level={4}
						title="This chat no longer exists."
						description="It may have been deleted or archived, or the link may be mistyped."
						actions={
							<>
								<Button onClick={() => toast.success('New chat')}>
									<SquarePenIcon aria-hidden />
									New chat
								</Button>
								<Button variant="outline" onClick={() => toast.success('Search chats')}>
									<SearchIcon aria-hidden />
									Search chats
								</Button>
							</>
						}
					/>
				</Panel>
			</Example>
		</Section>
	);
}

const FENCE = '```';

const OUTSIDE_SAMPLE =
	'The residuals fan out:\n\n![residuals by fitted value](https://plots.example/residuals.png?run=12)';

/** An invented answer with everything that used to overflow (#946, #1082, #1086, #940). */
const ANSWER_SAMPLE = String.raw`Ridge regression shrinks the coefficients towards zero, which trades a little bias for a lot less variance. Ten-fold cross-validation on the invented data set:

| Model | $\lambda$ | Train RMSE | Test RMSE | R² | Coefficients | Non-zero | Fit time, ms | Notes |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Least squares | 0 | 1.92 | 2.41 | 0.71 | 12 | 12 | 3 | Follows the noise |
| Ridge | 0.1 | 1.95 | 2.30 | 0.74 | 12 | 12 | 4 | |
| Ridge | 1 | 2.01 | 2.18 | 0.77 | 12 | 12 | 4 | Lowest test error |
| Ridge | 10 | 2.24 | 2.29 | 0.74 | 12 | 12 | 4 | Over-shrunk |
| Lasso | 0.05 | 2.03 | 2.21 | 0.76 | 12 | 7 | 9 | Drops five features |

$$\hat{\beta}_{\text{ridge}} = \operatorname*{arg\,min}_{\beta} \left\{ \sum_{i=1}^{n} \left( y_i - \beta_0 - \sum_{j=1}^{p} x_{ij} \beta_j \right)^2 + \lambda \sum_{j=1}^{p} \beta_j^2 \right\} = \left( X^\top X + \lambda I_p \right)^{-1} X^\top y$$

- [x] Standardise the features first
- [x] Choose $\lambda$ by cross-validation
- [ ] Plot the residuals against the fitted values

${FENCE}python
import numpy as np


def standardise(x: np.ndarray) -> np.ndarray:
    """Centre each column and scale it to unit variance."""
    return (x - x.mean(axis=0)) / x.std(axis=0, ddof=1)


def ridge(x: np.ndarray, y: np.ndarray, lam: float) -> np.ndarray:
    """The ridge coefficients for one penalty, intercept first."""
    n, p = x.shape
    design = np.column_stack([np.ones(n), x])
    penalty = lam * np.eye(p + 1)
    penalty[0, 0] = 0.0  # the intercept is not shrunk
    return np.linalg.solve(design.T @ design + penalty, design.T @ y)


def rmse(x: np.ndarray, y: np.ndarray, beta: np.ndarray) -> float:
    fitted = beta[0] + x @ beta[1:]
    return float(np.sqrt(np.mean((y - fitted) ** 2)))


def cross_validate(x: np.ndarray, y: np.ndarray, lams: list[float], k: int = 10) -> dict[float, float]:
    """Mean test RMSE over k folds for each penalty."""
    rng = np.random.default_rng(7)
    folds = np.array_split(rng.permutation(len(y)), k)
    scores: dict[float, float] = {}
    for lam in lams:
        errors = []
        for fold in folds:
            train = np.setdiff1d(np.arange(len(y)), fold)
            beta = ridge(x[train], y[train], lam)
            errors.append(rmse(x[fold], y[fold], beta))
        scores[lam] = float(np.mean(errors))
    return scores


x = standardise(np.loadtxt("features.csv", delimiter=",", skiprows=1))
y = np.loadtxt("target.csv", delimiter=",", skiprows=1)
print(cross_validate(x, y, [0.0, 0.1, 1.0, 10.0]))
${FENCE}`;

const reply = (id: string, content: string, extra: Partial<Message> = {}): Message => ({
	id,
	parentId: null,
	childrenIds: [],
	role: 'assistant',
	content,
	done: true,
	modelName: 'Coder',
	...extra
});
const STOPPED_REPLY = reply('ui-stopped', 'The standard error falls with the square root of the sample size, so', {
	stopped: true
});
const LENGTH_REPLY = reply(
	'ui-length',
	'Step one: centre each column. Step two: scale it to unit variance. Step three:',
	{
		finish_reason: 'length'
	}
);
const FAILED_REPLY = reply('ui-failed', '', {
	error: { content: 'Error code: 401 - {"error": {"message": "No auth credentials found"}}' }
});
const historyOf = (m: Message): History => ({ currentId: m.id, messages: { [m.id]: m } });
const said = (what: string) => () => toast.success(what);
const DEMO_HANDLERS = {
	onBranch: () => {},
	onRegenerate: said('Regenerating'),
	onFollowUp: () => {},
	onRetry: said('Regenerating'),
	onContinue: said('Continuing')
};

const SAMPLE_PLAN = parsePlan([
	{ id: '1', content: 'Load the survey data and check for missing values', status: 'completed' },
	{ id: '2', content: 'Fit the regression and check its residuals', status: 'in_progress' },
	{ id: '3', content: 'Plot the coefficients with their intervals', status: 'pending' },
	{ id: '4', content: 'Email the report', status: 'cancelled' }
]);

const SAMPLE_CONTEXT = [
	{ used: 20480, window: 65536, threshold: 52000, breakdown: { system: 2100, tools: 6300, messages: 12080 } },
	{
		used: 53500,
		window: 65536,
		threshold: 52000,
		measured: true,
		breakdown: { system: 2100, tools: 6300, messages: 12080, steps: 30020, summary: 3000 }
	},
	{ used: 12345, window: null, threshold: null, breakdown: { system: 2100, messages: 10245 } }
].map(parseContextReading);

/** Invented sub-agents, one in each state, as the Agents section lists them. */
const SAMPLE_AGENTS_AT = Math.floor(Date.now() / 1000);
const SAMPLE_AGENTS = parseSubagents([
	{
		id: 'ui-agent-3',
		task: 'Fit the regression and check its residuals',
		mode: 'background',
		state: 'running',
		started_at: SAMPLE_AGENTS_AT - 140,
		duration: 140,
		context: { used: 24576, window: 65536, threshold: 52000, breakdown: { system: 2100, tools: 6300, steps: 16176 } },
		last_step: {
			type: 'function_call',
			id: 'ui-call',
			call_id: 'ui-call',
			name: 'bash',
			arguments: JSON.stringify({ command: 'python fit.py', description: 'Fit the model on the cleaned data' }),
			status: 'in_progress'
		}
	},
	{
		id: 'ui-agent-2',
		task: 'Load the survey data and check for missing values',
		mode: 'foreground',
		state: 'done',
		started_at: SAMPLE_AGENTS_AT - 900,
		duration: 192,
		context: { used: 9800, window: 65536, threshold: 52000, breakdown: { system: 2100, messages: 7700 } },
		last_step: {
			type: 'message',
			id: 'ui-text',
			content: [{ type: 'output_text', text: '412 rows, 3 with a missing income; they are left out.' }]
		}
	},
	{
		id: 'ui-agent-1',
		task: 'Plot the coefficients with their intervals',
		mode: 'foreground',
		state: 'failed',
		started_at: SAMPLE_AGENTS_AT - 1500,
		duration: 31
	},
	{
		id: 'ui-agent-0',
		task: 'Email the report',
		mode: 'background',
		state: 'cancelled',
		started_at: SAMPLE_AGENTS_AT - 1800,
		duration: 4
	}
]);

export function ContentSection() {
	return (
		<Section
			id="content"
			title="Answers: prose, mathematics and code"
			lead="What a model writes is the reason the app exists, so it gets the reading size, a measured line and one treatment wherever it appears: chat, notes, the playground, reports. Code takes its colours from the same tokens in both themes."
			rules={[
				'CNT-1',
				'CNT-2',
				'CNT-3',
				'CNT-5',
				'CNT-6',
				'LAY-9',
				'CNT-7',
				'CNT-9',
				'TYP-5',
				'DAT-6',
				'FBK-1',
				'FBK-3',
				'FBK-4',
				'COL-3',
				'ACT-5',
				'ACT-7',
				'TYP-6',
				'DAT-5',
				'STA-1',
				'STA-2',
				'STA-3',
				'STA-4',
				'ACT-4',
				'TYP-7',
				'LAY-3',
				'CNV-2',
				'CNV-4'
			]}
		>
			<Example
				title="A rendered answer: a wide table, a long equation, a task list and a long code block"
				note="The chat's own renderer. The table and the equation scroll inside their frames and shade the edge that hides the rest; a code block over 25 lines can be collapsed, and Wrap lines is one setting for every block."
			>
				<div className="max-w-[72ch]">
					<Markdown id="ui-answer" content={ANSWER_SAMPLE} />
				</div>
			</Example>
			<Example
				title="A picture from another site"
				note="Nothing is fetched from another site until the person asks: the box names the site and shows the address, since the address itself can carry what the chat said. Images, videos, audio, embedded pages and diagrams that hold a picture all use it, in chats, notes, shared chats and channels."
			>
				<div className="max-w-[72ch]">
					<Markdown id="ui-outside" content={OUTSIDE_SAMPLE} />
				</div>
			</Example>
			<Example
				title="A reply that failed, and replies that were cut off"
				note="A failure says what happened in the provider's own words, what to do for a cause it recognises, and offers Retry and Try another model. A reply that was stopped, or that reached the token limit, says so where it ends, with labelled Continue and Regenerate."
			>
				<div className="flex max-w-[72ch] flex-col gap-6">
					<ErrorReply
						message={FAILED_REPLY}
						onRetry={said('Retrying')}
						onTryAnotherModel={said('Opened the model picker')}
					/>
					{[STOPPED_REPLY, LENGTH_REPLY].map((m) => (
						<ResponseMessage key={m.id} history={historyOf(m)} message={m} h={DEMO_HANDLERS} isLast chatId={null} />
					))}
				</div>
			</Example>
			<Example
				title="A reply's steps"
				note="Each step is one line that says what it did; steps in a row collapse to the one the chain is at. The orb below the reply is its spinner while it is written."
			>
				<div className="max-w-[72ch]">
					<ReplySteps id="ui-steps" output={SAMPLE_STEPS} done={false} />
					<ReplyOrb output={SAMPLE_STEPS} />
				</div>
			</Example>
			<Example
				title="A model's plan, above the message box"
				note="The checklist a model keeps with its task-list tools, as plain grey lines like a reply's steps: no box and no header bar, a first line with the step icon and the count, then each step's state as an icon and, for a screen reader, a word. The step in progress is in the normal text colour and named. The first line collapses it to one line that names the step in progress, and the choice is kept per chat; the whole plan is also Activity's Plan section."
			>
				<div className="max-w-3xl">
					<PlanList chatId={null} plan={SAMPLE_PLAN} generating phone={false} />
				</div>
			</Example>
			<Example
				title="The message box"
				note="One line (LAY-10): + at its start, the text, Send at its end. It grows with the text and the buttons stay at its foot. What changes how the message is answered sits under it, at the end, in quiet buttons. Everything that is added or switched is behind +, whose badge counts only what differs from how the chat's model starts: web search is on by default here, so turning it off counts 1."
			>
				<MessageBoxDemo />
			</Example>
			<Example
				title="How much the model thinks, under the message box"
				note="The level in words: what the default stands for when something sets it, else Default effort. The menu lists only what the served model supports. A level the model does not offer, kept from another model, turns the warning colour with an alert icon, and its name, tooltip and menu say so in words (COL-3)."
			>
				<div className="flex flex-wrap items-center gap-4">
					<EffortDemo choices={['none', 'low', 'medium', 'high']} />
					<EffortDemo choices={['none', 'low', 'medium', 'high']} start="high" />
					<EffortDemo choices={['none']} start="medium" />
				</div>
			</Example>
			<Example
				title="Behind + on a phone"
				note="The phone's message box is one pill: this button, the text and Send (LAY-9). The sheet holds what the wide + menu does; the badge, and the button's name, count only what differs from how the chat's model starts. A dialog opened from it gives the focus back to +."
			>
				<ComposerSheetDemo />
			</Example>
			<Example
				title="How much context is used, under the message box"
				note="The latest request as a ring, where 100% is where earlier steps start to be summarized, or the end of the model's window when compaction is off. From 100% (90% with compaction off) it turns the warning colour and says so; at the window, the danger colour. With no known window it shows the tokens alone. There it opens Activity on Context; in a sub-agent's row it is only a picture with a name. Second row: the phone's, in the app bar, with the percentage inside the ring."
			>
				<div className="flex flex-wrap items-center gap-4">
					{SAMPLE_CONTEXT.map((reading) => (
						<ContextMeter key={`${reading?.used}`} reading={reading} onOpen={said('Opened Activity on Context')} />
					))}
				</div>
				<div className="mt-4 flex flex-wrap items-center gap-4">
					{SAMPLE_CONTEXT.map((reading) => (
						<ContextMeter
							phone
							key={`${reading?.used}`}
							reading={reading}
							onOpen={said('Opened Activity on Context')}
						/>
					))}
				</div>
			</Example>
			<Example
				title="The numbers behind it, in Activity's Context section"
				note="The tokens used, of where compaction starts, in tabular figures (TYP-6), the request's parts as a stacked bar in the series colours (COL-8) and as a list, past the threshold in words as well as the warning colour (COL-3), and the model's full window. Left, a measured reading past the threshold; right, one with no known window."
			>
				<div className="grid gap-4 md:grid-cols-2">
					{SAMPLE_CONTEXT.slice(1).map(
						(reading) =>
							reading && (
								<Panel key={reading.used} className="p-4">
									<ContextBreakdown reading={reading} />
								</Panel>
							)
					)}
				</div>
			</Example>
			<Example
				title="Activity, the chat's side panel"
				note="One button in the chat header, on every chat, opens one side panel (CNV-2) showing one scrolling summary, a section for each thing the chat has: Plan, Agents, Files and Context. A section known to be empty is left out; one that is loading or failed stays (STA-3, STA-4). Controls is a row at the end that opens the chat's parameters in the same panel, with a way back. The button's badge counts the running sub-agents in tabular figures and its name says so ('1 agent running'), else 'Activity'; its dot says the chat's parameters were changed, in words for a screen reader. It opens at the top; the context meter opens it at Context and the Controls shortcut on Controls. Long lists show their first rows and Show all. On a phone it is a full-screen sheet with 44 px rows (LAY-3)."
			>
				<ChatSidebarDemo plan={SAMPLE_PLAN} agents={SAMPLE_AGENTS} context={SAMPLE_CONTEXT[1]} />
			</Example>
			<Example
				title="A chat's sub-agents, in Activity"
				note="Activity's Agents section (CNV-2), with the running ones always among the first shown. Each row opens the sub-agent's chat (ACT-7) and says its task, its state as a word with an icon in its status colour (COL-3), its mode, when it started (the exact time on hover, DAT-5) and how long it ran in tabular figures (TYP-6), and its last step, titled as a reply's steps are. Beside it are its context meter and, while it runs, Stop, which says Stopping… while it is asked (ACT-5). With none the section is left out; a failed load says so in place, with Try again (STA-1)."
			>
				<Panel className="max-w-sm p-3">
					<AgentsList
						rows={SAMPLE_AGENTS}
						loading={false}
						failed={false}
						onRetry={() => {}}
						onOpen={said("Opened the sub-agent's chat")}
						onStop={async () => {
							toast.success('Stopped the sub-agent');
						}}
					/>
				</Panel>
			</Example>
			<Example
				title="A chat's sandbox files, in Activity"
				note="Activity's Files section (CNV-2), on every saved chat where code can run. It first offers Show files, since listing may start a stopped sandbox. It lists the sandbox one folder at a time: a folder's row opens and closes it (aria-expanded) and lists it once, and Download as a zip is beside it (ACT-4, named with a tooltip; busy while it runs, ACT-5). A file's row says its kind and size in tabular figures (TYP-6) and opens it read-only in the canvas with the canvas's own viewers (CNV-4), whose bar offers Back to files; one over 10 MiB offers only Download. Links are listed and never opened. A long name is cut and whole in its title (TYP-7); every row and button is 44 px on touch (LAY-3). Below it: the first listing, which may start a stopped sandbox and says so (STA-2), the empty sandbox (STA-3), the agent holding the sandbox (the warning colour, with Try again) and a server without a sandbox (STA-4)."
			>
				<FilesTabDemo />
			</Example>
			<Example
				title="A sub-agent's chat says whose it is"
				note="Just above a sub-agent's message box, above its plan: a link back to the chat that started it. While it runs, a message sent there reaches it before its next step; once it has ended, the note says the parent is not told about messages sent there. Its close button is named (ACT-4) and 44 px on touch (LAY-3); closing it moves focus to the message box, and closed, the note stays hidden in that chat for the browser session. Close one here and Show again brings it back."
			>
				<SubagentBannerDemo />
			</Example>
			<Example
				title="The code editor is a field"
				note="A label that names the content, the field's edge and fill, and a help line saying how to leave it. Press Check the code: Black cannot parse the last line, so its line is marked, its number turns red, and the help line says where, with Black's words behind Details. The editors do this before saving, so code that isn't valid Python is not sent."
			>
				<Panel>
					<CodeEditorFieldDemo />
				</Panel>
			</Example>
			<Example
				title="A highlight"
				note="Text the writer highlighted, in a note or an answer, reads like the words around it in every theme: at least 7:1, as body text is."
			>
				<HighlightDemo />
			</Example>
		</Section>
	);
}

/** An invented reply part-way through: a thought, two commands (one failed), a file written, one running. */
const SAMPLE_STEPS = [
	{
		type: 'reasoning',
		id: 's1',
		status: 'completed',
		duration: 4,
		content: [{ type: 'output_text', text: 'Count the rows first.' }]
	},
	{
		type: 'message',
		id: 's2',
		role: 'assistant',
		content: [{ type: 'output_text', text: 'I will check the data first.' }]
	},
	{
		type: 'function_call',
		id: 's3',
		call_id: 's3',
		name: 'bash',
		arguments: JSON.stringify({ command: 'wc -l data/trials.csv' }),
		status: 'completed'
	},
	{
		type: 'function_call_output',
		call_id: 's3',
		output: [
			{ type: 'input_text', text: JSON.stringify({ returncode: 0, stdout: '1201 data/trials.csv\n', stderr: '' }) }
		]
	},
	{
		type: 'function_call',
		id: 's4',
		call_id: 's4',
		name: 'bash',
		arguments: JSON.stringify({ command: 'python3 regress.py --model logit' }),
		status: 'completed'
	},
	{
		type: 'function_call_output',
		call_id: 's4',
		output: [
			{
				type: 'input_text',
				text: JSON.stringify({
					returncode: 1,
					stdout: '',
					stderr: "ModuleNotFoundError: No module named 'statsmodel'\n"
				})
			}
		]
	},
	{
		type: 'function_call',
		id: 's5',
		call_id: 's5',
		name: 'write_file',
		arguments: JSON.stringify({ path: '/workspace/regress.py', content: 'import statsmodels.api as sm\n' }),
		status: 'completed'
	},
	{
		type: 'function_call_output',
		call_id: 's5',
		output: [{ type: 'input_text', text: JSON.stringify({ path: '/workspace/regress.py', bytes_written: 29 }) }]
	},
	{
		type: 'function_call',
		id: 's6',
		call_id: 's6',
		name: 'bash',
		arguments: JSON.stringify({ command: 'python3 regress.py --model logit' }),
		status: 'in_progress'
	}
];

/** The two sub-agent notes, each closable, with a way to bring them back. */
function SubagentBannerDemo() {
	const [closed, setClosed] = useState<boolean[]>([false, false]);
	const close = (i: number) => setClosed((c) => c.map((v, j) => (j === i ? true : v)));
	return (
		<div className="flex max-w-3xl flex-col gap-3">
			{!closed[0] && (
				<SubagentBanner parentChatId="ui-parent" parentTitle="Survey analysis" running onClose={() => close(0)} />
			)}
			{!closed[1] && (
				<SubagentBanner
					parentChatId="ui-parent"
					parentTitle="Survey analysis"
					running={false}
					onClose={() => close(1)}
				/>
			)}
			{closed.some(Boolean) && (
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="self-start"
					onClick={() => setClosed([false, false])}
				>
					Show again
				</Button>
			)}
		</div>
	);
}
