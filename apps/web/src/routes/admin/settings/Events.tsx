import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Settings, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Tip } from '@/components/common/Tip';
import { SettingSelect, SettingSwitch, SettingsSection } from '@/components/settings/controls';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RowButton } from '@/components/ui/row-button';
import {
	createEventWebhook,
	deleteEventWebhook,
	type EventWebhook,
	getEvents,
	getEventWebhooks,
	updateEventWebhook
} from '@/lib/apis';
import { getGroupInfoById, getGroups } from '@/lib/apis/groups';
import { getUserInfoById, searchUsers } from '@/lib/apis/users';
import { useAuthStore } from '@/lib/stores/authStore';
import { cn } from '@/lib/utils';
import {
	addFilter,
	blankForm,
	errorMessage,
	eventSummary,
	filterEvents,
	isValidPattern,
	removeFilter,
	setAllEvents,
	sortWebhooks,
	type TargetMode,
	targetSummary,
	targetsFor,
	targetsToState,
	toggleEvent,
	urlHost,
	type WebhookForm,
	webhookPayload
} from './eventWebhooks';

type Named = { id: string; name?: string; email?: string };

const Chip = ({
	label,
	kind,
	onRemove,
	mono
}: {
	label: string;
	kind?: string;
	onRemove: () => void;
	mono?: boolean;
}) => (
	<div className="bg-muted flex items-center gap-1 rounded-full px-2 py-1 text-xs">
		<span className={cn('max-w-36 truncate', mono && 'max-w-none font-mono break-all')}>{label}</span>
		{kind && <span className="text-muted-foreground">{kind}</span>}
		<Button variant="ghost" size="icon-xs" type="button" aria-label={`Remove ${label}`} onClick={onRemove}>
			<X className="size-3" strokeWidth={2} />
		</Button>
	</div>
);

/**
 * Ports Events.svelte's dialog: create or edit one webhook -- where it posts,
 * which events it wants, and whose events it receives.
 */
function WebhookDialog({
	open,
	editing,
	catalog,
	groups,
	onClose,
	onSaved
}: {
	open: boolean;
	editing: EventWebhook | null;
	catalog: { event: string; message: string }[];
	groups: Named[];
	onClose: () => void;
	onSaved: () => Promise<void>;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const [form, setForm] = useState<WebhookForm>(blankForm);
	const [pattern, setPattern] = useState('');
	const [mode, setMode] = useState<TargetMode>('all');
	const [userIds, setUserIds] = useState<string[]>([]);
	const [groupIds, setGroupIds] = useState<string[]>([]);
	const [known, setKnown] = useState<{ users: Record<string, Named>; groups: Record<string, Named> }>({
		users: {},
		groups: {}
	});
	const [query, setQuery] = useState('');
	const [userResults, setUserResults] = useState<Named[]>([]);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [saving, setSaving] = useState(false);
	const searchSeq = useRef(0);

	const events = useMemo(() => catalog.map((c) => c.event), [catalog]);
	const details = useMemo(() => Object.fromEntries(catalog.map((c) => [c.event, c])), [catalog]);
	const allEvents = form.events.includes('*');
	const exact = form.events.filter((e) => e !== '*' && !e.endsWith('.*'));

	// Seed from the webhook being edited (or blank) each time the dialog opens.
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		setPattern('');
		setQuery('');
		setUserResults([]);
		setKnown({ users: {}, groups: {} });
		if (!editing) {
			setForm(blankForm());
			setMode('all');
			setUserIds([]);
			setGroupIds([]);
			return;
		}
		setForm({
			id: editing.id,
			name: editing.name,
			url: editing.url,
			enabled: editing.enabled,
			events: editing.events?.length ? [...editing.events] : ['*']
		});
		const state = targetsToState(editing.targets);
		setMode(state.mode);
		setUserIds(state.userIds);
		setGroupIds(state.groupIds);
		// Names for the chips: users by lookup, groups from the list already loaded.
		(async () => {
			const users: Record<string, Named> = {};
			const grps: Record<string, Named> = {};
			await Promise.all([
				...state.userIds.map(async (id) => {
					const u = await getUserInfoById(token, id).catch(() => null);
					if (u) users[id] = u;
				}),
				...state.groupIds.map(async (id) => {
					const g = groups.find((x) => x.id === id) ?? (await getGroupInfoById(token, id).catch(() => null));
					if (g) grps[id] = g;
				})
			]);
			if (!cancelled) setKnown({ users, groups: grps });
		})();
		return () => {
			cancelled = true;
		};
		// Seeded when the dialog opens; edits inside it are local.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, editing]);

	// Debounced user search; a stale response never overwrites a newer one.
	useEffect(() => {
		const q = query.trim();
		if (!q) {
			setUserResults([]);
			return;
		}
		const seq = ++searchSeq.current;
		const timer = setTimeout(async () => {
			const res = await searchUsers(token, query, 'name', 'asc', 1).catch(() => null);
			if (seq === searchSeq.current) setUserResults((res?.users ?? []) as Named[]);
		}, 250);
		return () => clearTimeout(timer);
	}, [query, token]);

	const groupResults = query.trim()
		? groups
				.filter((g) => g.name?.toLowerCase().includes(query.trim().toLowerCase()) && !groupIds.includes(g.id))
				.slice(0, 5)
		: [];
	const userHits = userResults.filter((u) => !userIds.includes(u.id)).slice(0, 5);

	const addPattern = () => {
		const value = pattern.trim();
		if (!value) return;
		if (!isValidPattern(value, events)) {
			toast.error('Use a valid event name or pattern like user.*');
			return;
		}
		setForm((f) => ({ ...f, events: addFilter(f.events, value) }));
		setPattern('');
	};
	const addUser = (u: Named) => {
		setUserIds((ids) => (ids.includes(u.id) ? ids : [...ids, u.id]));
		setKnown((k) => ({ ...k, users: { ...k.users, [u.id]: u } }));
		setQuery('');
	};
	const addGroup = (g: Named) => {
		setGroupIds((ids) => (ids.includes(g.id) ? ids : [...ids, g.id]));
		setKnown((k) => ({ ...k, groups: { ...k.groups, [g.id]: g } }));
		setQuery('');
	};

	const save = async () => {
		setSaving(true);
		try {
			const payload = webhookPayload(form, targetsFor(mode, userIds, groupIds));
			if (editing) await updateEventWebhook(token, form.id, payload);
			else await createEventWebhook(token, payload);
			await onSaved();
			toast.success('Webhook saved');
			onClose();
		} catch (error) {
			toast.error(errorMessage(error, 'Failed to save webhook'));
		} finally {
			setSaving(false);
		}
	};
	const remove = async () => {
		if (!editing) return;
		try {
			await deleteEventWebhook(token, editing.id);
			await onSaved();
			toast.success('Webhook deleted');
			onClose();
		} catch (error) {
			toast.error(errorMessage(error, 'Failed to delete webhook'));
		}
	};

	return (
		<>
			<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
				<DialogContent className="max-h-[calc(var(--visible-height)-2rem)] overflow-y-auto sm:max-w-md">
					<DialogHeader>
						<DialogTitle className="text-sm font-medium">{editing ? 'Edit webhook' : 'Add webhook'}</DialogTitle>
						<DialogDescription className="sr-only">
							Where matching events are posted, and which events and users it covers.
						</DialogDescription>
					</DialogHeader>
					<form
						className="flex flex-col"
						onSubmit={(e) => {
							e.preventDefault();
							e.stopPropagation();
							if (!saving) save();
						}}
					>
						<label htmlFor="event-webhook-name" className="text-muted-foreground mb-0.5 text-xs">
							Name
						</label>
						<Input
							id="event-webhook-name"
							type="text"
							placeholder="Identity audit"
							autoComplete="off"
							value={form.name}
							onChange={(e) => setForm({ ...form, name: e.target.value })}
						/>

						<label htmlFor="event-webhook-url" className="text-muted-foreground mt-2 mb-0.5 text-xs">
							URL
						</label>
						<div className="flex items-center gap-2">
							<Input
								id="event-webhook-url"
								type="url"
								placeholder="https://example.com/events"
								autoComplete="off"
								required
								value={form.url}
								onChange={(e) => setForm({ ...form, url: e.target.value })}
							/>
							<Tip content={form.enabled ? 'Enabled' : 'Disabled'}>
								<span>
									<SettingSwitch
										checked={form.enabled}
										onChange={(v) => setForm({ ...form, enabled: v })}
										label="Enabled"
									/>
								</span>
							</Tip>
						</div>

						<div className="mt-3 flex items-center justify-between gap-3">
							<label htmlFor="event-webhook-targets" className="text-muted-foreground text-xs">
								Send events for
							</label>
							<SettingSelect id="event-webhook-targets" value={mode} onChange={(v) => setMode(v as TargetMode)}>
								<option value="all">All users and system events</option>
								<option value="system">System events only</option>
								<option value="selected">Specific users or groups</option>
							</SettingSelect>
						</div>
						<p className="text-muted-foreground mt-1 text-xs">
							{mode === 'all' &&
								'Receives matching events across the instance, including system/config events and events associated with any user.'}
							{mode === 'system' && 'Receives matching events that are not associated with a user.'}
							{mode === 'selected' &&
								'Receives matching user-associated events only when the actor, user subject, or user data matches these users or current group members. System/config events are not sent.'}
						</p>

						{mode === 'selected' && (
							<div className="mt-2">
								{(userIds.length > 0 || groupIds.length > 0) && (
									<div className="mb-2 flex flex-wrap gap-1">
										{groupIds.map((id) => (
											<Chip
												key={`g-${id}`}
												label={known.groups[id]?.name ?? id}
												kind="group"
												onRemove={() => setGroupIds((ids) => ids.filter((x) => x !== id))}
											/>
										))}
										{userIds.map((id) => (
											<Chip
												key={`u-${id}`}
												label={known.users[id]?.name ?? id}
												kind="user"
												onRemove={() => setUserIds((ids) => ids.filter((x) => x !== id))}
											/>
										))}
									</div>
								)}
								<div className="relative">
									<Input
										type="text"
										placeholder="Search users or groups"
										autoComplete="off"
										aria-label="Search users or groups"
										value={query}
										onChange={(e) => setQuery(e.target.value)}
									/>
									{query.trim() && (groupResults.length > 0 || userHits.length > 0) && (
										<div className="bg-popover absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded-lg border py-1 shadow-lg">
											{groupResults.map((g) => (
												<RowButton
													className="flex items-center justify-between rounded-none px-3 py-2"
													key={`g-${g.id}`}
													onClick={() => addGroup(g)}
												>
													<span className="truncate">{g.name}</span>
													<span className="text-muted-foreground">Group</span>
												</RowButton>
											))}
											{userHits.map((u) => (
												<RowButton
													className="flex items-center justify-between rounded-none px-3 py-2"
													key={`u-${u.id}`}
													onClick={() => addUser(u)}
												>
													<span className="truncate">
														{u.name}
														{u.email && <span className="text-muted-foreground"> ({u.email})</span>}
													</span>
													<span className="text-muted-foreground">User</span>
												</RowButton>
											))}
										</div>
									)}
								</div>
							</div>
						)}

						<div className="mt-3 flex items-center justify-between">
							<span className="text-muted-foreground text-xs">Events</span>
							<div className="flex items-center gap-1.5">
								<Checkbox
									id="event-webhook-all-events"
									checked={allEvents}
									onCheckedChange={(checked) => setForm({ ...form, events: setAllEvents(checked === true) })}
								/>
								<Label htmlFor="event-webhook-all-events" className="text-xs font-normal">
									All events
								</Label>
							</div>
						</div>

						{!allEvents && (
							<div className="mt-2 flex flex-col gap-2">
								{form.events.length > 0 && (
									<div className="flex flex-wrap gap-1">
										{form.events.map((event) => (
											<Chip
												key={event}
												mono
												label={event}
												onRemove={() => setForm({ ...form, events: removeFilter(form.events, event) })}
											/>
										))}
									</div>
								)}
								<div className="flex gap-2">
									<Input
										className="flex-1 font-mono"
										type="text"
										placeholder="Search or add pattern"
										aria-label="Search or add pattern"
										autoComplete="off"
										value={pattern}
										onChange={(e) => setPattern(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === 'Enter') {
												e.preventDefault();
												addPattern();
											}
										}}
									/>
									<Button variant="ghost" size="sm" type="button" onClick={addPattern}>
										Add
									</Button>
								</div>
								<div className="max-h-36 overflow-y-auto pb-0.5">
									{filterEvents(events, pattern).map((event) => (
										<div key={event} className="flex items-start gap-2 py-0.5 text-xs">
											<Checkbox
												id={`event-webhook-event-${event}`}
												className="mt-0.5"
												checked={exact.includes(event)}
												onCheckedChange={() => setForm({ ...form, events: toggleEvent(form.events, event) })}
											/>
											<Label
												htmlFor={`event-webhook-event-${event}`}
												className="block min-w-0 text-xs leading-normal font-normal"
											>
												<span className="font-mono break-all">{event}</span>
												<span className="text-muted-foreground ml-1">{details[event]?.message}</span>
											</Label>
										</div>
									))}
								</div>
								<p className="text-muted-foreground text-xs">
									Event names may change as local-llm evolves. Use broad patterns like user.* for integrations that
									should continue across new related events.
								</p>
							</div>
						)}

						<div className="flex items-center justify-between pt-4">
							<div>
								{editing && (
									<Button variant="destructive" size="sm" type="button" onClick={() => setConfirmDelete(true)}>
										Delete webhook
									</Button>
								)}
							</div>
							<Button type="submit" disabled={saving}>
								Save
							</Button>
						</div>
					</form>
				</DialogContent>
			</Dialog>
			<ConfirmDialog
				open={confirmDelete}
				onOpenChange={setConfirmDelete}
				title={`Delete “${editing?.id === 'default' ? 'Default webhook' : (editing?.name ?? '')}”?`}
				confirmLabel="Delete webhook"
				destructive
				onConfirm={remove}
			>
				It stops receiving events at {editing?.url}. This cannot be undone.
			</ConfirmDialog>
		</>
	);
}

/** Ports the list half of Events.svelte: the "Events" section of General. */
export function Events() {
	const token = useAuthStore((s) => s.token) ?? '';
	const queryClient = useQueryClient();
	const [dialog, setDialog] = useState<{ open: boolean; editing: EventWebhook | null }>({ open: false, editing: null });
	const data = useQuery({
		queryKey: ['admin-settings', 'event-webhooks'],
		gcTime: 0,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		queryFn: async () => {
			const [catalog, webhooks, groups] = await Promise.all([
				getEvents(token),
				getEventWebhooks(token),
				getGroups(token, true).catch(() => [])
			]);
			return {
				catalog: [...(catalog?.events ?? [])].sort((a, b) => a.event.localeCompare(b.event)),
				webhooks: sortWebhooks(webhooks ?? []),
				groups: (groups ?? []) as Named[]
			};
		}
	});
	useEffect(() => {
		if (data.isError) toast.error(errorMessage(data.error, 'Failed to load webhooks'));
	}, [data.isError, data.error]);

	const webhooks = data.data?.webhooks ?? [];
	const reload = async () => {
		await queryClient.invalidateQueries({ queryKey: ['admin-settings', 'event-webhooks'] });
	};

	// Flip at once, put it back if the server says no.
	const toggle = async (webhook: EventWebhook, enabled: boolean) => {
		const key = ['admin-settings', 'event-webhooks'];
		const previous = queryClient.getQueryData<NonNullable<typeof data.data>>(key);
		queryClient.setQueryData(
			key,
			previous && { ...previous, webhooks: previous.webhooks.map((w) => (w.id === webhook.id ? { ...w, enabled } : w)) }
		);
		try {
			await updateEventWebhook(token, webhook.id, { enabled });
		} catch (error) {
			queryClient.setQueryData(key, previous);
			toast.error(errorMessage(error, 'Failed to update webhook'));
		}
	};

	return (
		<SettingsSection title="Events">
			<div className="flex items-start justify-between gap-4">
				<div className="min-w-0">
					<div className="text-muted-foreground text-xs">Webhooks</div>
					<p className="text-foreground-muted mt-1.5 text-caption">
						Send product events as JSON to external services. Chat destinations receive readable messages.
					</p>
				</div>
				<Tip content="Add webhook">
					<Button
						variant="ghost"
						size="icon-sm"
						className="justify-center"
						type="button"
						aria-label="Add webhook"
						onClick={() => setDialog({ open: true, editing: null })}
					>
						<Plus className="size-4" />
					</Button>
				</Tip>
			</div>

			<div className="flex flex-col gap-1">
				{webhooks.map((webhook) => (
					<div key={webhook.id} className="flex w-full items-center gap-2" data-testid="webhook-row">
						<div className="min-w-0 flex-1 truncate text-sm">
							<span>{webhook.id === 'default' ? 'Default webhook' : webhook.name}</span>
							<span className="text-muted-foreground text-xs">
								{' '}
								- {urlHost(webhook.url)} - {eventSummary(webhook)} - {targetSummary(webhook)}
							</span>
						</div>
						{/* DAT-3, COL-2: a row's state is a neutral badge, never a dimmed row. */}
						{!webhook.enabled && <Badge variant="secondary">Off</Badge>}
						<div className="flex items-center gap-1">
							<Tip content="Configure">
								<Button
									variant="ghost"
									size="icon-sm"
									type="button"
									aria-label={`Configure ${webhook.name}`}
									onClick={() => setDialog({ open: true, editing: webhook })}
								>
									<Settings className="size-4" />
								</Button>
							</Tip>
							<Tip content={webhook.enabled ? 'Enabled' : 'Disabled'}>
								<span>
									<SettingSwitch
										checked={webhook.enabled}
										onChange={(v) => toggle(webhook, v)}
										label={`Enable ${webhook.name}`}
									/>
								</span>
							</Tip>
						</div>
					</div>
				))}
			</div>
			{data.data && webhooks.length === 0 && (
				<p className="text-muted-foreground text-xs">No event webhooks configured.</p>
			)}

			<WebhookDialog
				open={dialog.open}
				editing={dialog.editing}
				catalog={data.data?.catalog ?? []}
				groups={data.data?.groups ?? []}
				onClose={() => setDialog((d) => ({ ...d, open: false }))}
				onSaved={reload}
			/>
		</SettingsSection>
	);
}
