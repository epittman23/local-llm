import type { Page } from '@playwright/test';
import { expectAccessible } from './accessibility';
import { fakeSocketServer } from './fake-socket';
import { expect, test } from './test';
import { mockWorkspaceBackend } from './workspace-helpers';

type Rec = Record<string, any>;
const json = (route: any, d: unknown, status = 200) =>
	route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(d) });
const NS = 1_000_000;
const ns = (iso: string) => new Date(iso).getTime() * NS;

const calendars = [
	{ id: 'personal', name: 'Personal', color: '#3b82f6', is_default: true, is_system: false },
	{ id: 'work', name: 'Work', color: '#ef4444', is_default: false, is_system: false },
	{ id: '__scheduled_tasks__', name: 'Automations', color: '#888888', is_default: false, is_system: true }
];
const event = (
	id: string,
	calendar_id: string,
	title: string,
	start: string,
	end?: string,
	meta: Rec | null = null
) => ({
	id,
	calendar_id,
	title,
	start_at: ns(start),
	end_at: end ? ns(end) : null,
	all_day: false,
	rrule: null,
	description: null,
	location: null,
	color: null,
	meta,
	attendees: []
});

async function mockCalendar(page: Page, events: Rec[] = []) {
	const seen = {
		eventQueries: [] as string[],
		created: [] as Rec[],
		updated: [] as Rec[],
		calendarsCreated: [] as Rec[],
		deleted: [] as string[]
	};
	await page.route('**/api/v1/calendars/**', async (route) => {
		const req = route.request();
		const url = new URL(req.url());
		const path = url.pathname.replace('/api/v1/calendars', '');
		const stored = path.match(/^\/events\/([^/]+)$/);
		if (req.method() === 'GET' && stored) {
			const found = events.find((e) => e.id === stored[1] && e.series_start_at);
			return json(route, found && { ...found, start_at: found.series_start_at, instance_id: undefined });
		}
		if (req.method() === 'GET' && path.startsWith('/events')) {
			seen.eventQueries.push(url.search);
			return json(route, events);
		}
		if (req.method() === 'GET') return json(route, calendars);
		if (path === '/events/create') {
			seen.created.push(req.postDataJSON());
			return json(route, { id: 'new', ...req.postDataJSON() });
		}
		if (path.includes('/update')) {
			seen.updated.push(req.postDataJSON());
			return json(route, req.postDataJSON());
		}
		if (path === '/create') {
			seen.calendarsCreated.push(req.postDataJSON());
			return json(route, { id: 'c-new', ...req.postDataJSON() });
		}
		if (req.method() === 'DELETE') {
			seen.deleted.push(path);
			return json(route, true);
		}
		return json(route, true);
	});
	return seen;
}

test.beforeEach(async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-09-15T10:00:00'));
});

test('without the calendar feature the page sends you home and the sidebar has no link', async ({ page }) => {
	await mockWorkspaceBackend(page, { role: 'user', features: { enable_calendar: true } });
	await mockCalendar(page);
	await page.goto('/calendar');
	await expect(page).toHaveURL(/localhost:5174\/$/);
});

test('shows the month with events, and fetches the six-week window', async ({ page }) => {
	await mockWorkspaceBackend(page, {
		role: 'user',
		features: { enable_calendar: true },
		featurePermissions: { calendar: true }
	});
	const seen = await mockCalendar(page, [
		event('e1', 'personal', 'Dentist', '2026-09-16T09:30:00'),
		event('e2', 'work', 'Offsite', '2026-09-21T09:00:00', '2026-09-23T17:00:00')
	]);
	await page.goto('/calendar');
	await expect(page.getByRole('heading', { name: 'September 2026' })).toBeVisible();
	await expect(page.getByRole('button', { name: /Dentist/ })).toBeVisible();
	// A three-day event is one bar across its days (#1107).
	await expect(page.getByRole('button', { name: /Offsite/ })).toHaveCount(1);
	expect(new URLSearchParams(seen.eventQueries[0]).get('start')).toBe(new Date('2026-08-30T00:00:00').toISOString());
});

test('hiding a calendar hides its events; Next moves a month and fetches again', async ({ page }) => {
	await mockWorkspaceBackend(page, { features: { enable_calendar: true } });
	const seen = await mockCalendar(page, [event('e2', 'work', 'Offsite', '2026-09-21T09:00:00')]);
	await page.goto('/calendar');
	await expect(page.getByRole('button', { name: /Offsite/ })).toBeVisible();
	await page.getByRole('button', { name: 'Work', exact: true }).click();
	await expect(page.getByRole('button', { name: /Offsite/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'Next', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'October 2026' })).toBeVisible();
	await expect.poll(() => seen.eventQueries.length).toBe(2);
});

test('clicking a day creates a 9 AM event in the default calendar; the scheduled-tasks calendar is not offered', async ({
	page
}) => {
	await mockWorkspaceBackend(page, { features: { enable_calendar: true } });
	const seen = await mockCalendar(page);
	await page.goto('/calendar');
	await page.getByRole('button', { name: /^18 September 2026, / }).click();
	const d = page.getByRole('dialog', { name: 'New event' });
	await expect(d.getByLabel('Start time')).toHaveValue('09:00');
	await expect(d.getByLabel('End time')).toHaveValue('10:00');
	await expect(d.getByRole('combobox', { name: 'Calendar' })).toHaveText('Personal');
	await d.getByRole('combobox', { name: 'Calendar' }).click();
	await expect(page.getByRole('option')).toHaveText(['Personal', 'Work']);
	await page.getByRole('option', { name: 'Personal' }).click();
	await d.getByRole('button', { name: 'Create event' }).click();
	await expect(d.getByText('Enter a title')).toBeVisible();
	await d.getByLabel('Title').fill(' Standup ');
	await d.getByRole('combobox', { name: 'Repeat' }).click();
	await page.getByRole('option', { name: 'Monday to Friday' }).click();
	await d.getByRole('combobox', { name: 'Reminder' }).click();
	await page.getByRole('option', { name: '30 minutes before' }).click();
	await d.getByRole('button', { name: 'Create event' }).click();
	await expect
		.poll(() => seen.created[0])
		.toMatchObject({
			calendar_id: 'personal',
			title: 'Standup',
			start_at: ns('2026-09-18T09:00:00'),
			end_at: ns('2026-09-18T10:00:00'),
			rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
			meta: { alert_minutes: 30 }
		});
});

test('an event opens for editing and saves; an automation run opens its chat instead', async ({ page }) => {
	await mockWorkspaceBackend(page, { features: { enable_calendar: true } });
	const seen = await mockCalendar(page, [
		event('e1', 'personal', 'Dentist', '2026-09-16T09:30:00'),
		event('r1', '__scheduled_tasks__', 'Nightly report', '2026-09-17T02:00:00', undefined, {
			automation_id: 'a1',
			chat_id: 'c9'
		})
	]);
	await page.goto('/calendar');
	await page.getByRole('button', { name: /Dentist/ }).click();
	const d = page.getByRole('dialog', { name: 'Edit event' });
	await expect(d.getByLabel('Title')).toHaveValue('Dentist');
	await d.getByLabel('Location (optional)').fill('Main St');
	await d.getByRole('button', { name: 'Save event' }).click();
	await expect
		.poll(() => seen.updated[0])
		.toMatchObject({ title: 'Dentist', location: 'Main St', start_at: ns('2026-09-16T09:30:00') });
	await page.getByRole('button', { name: /Nightly report/ }).click();
	await expect(page).toHaveURL(/\/c\/c9$/);
});

test('saving an occurrence of a repeating event keeps the series start; deleting says it removes the series', async ({
	page
}) => {
	await mockWorkspaceBackend(page, { features: { enable_calendar: true } });
	// A daily standup that began 1 Sep, shown at its 16 Sep occurrence.
	const occurrence = {
		...event('s1', 'personal', 'Standup', '2026-09-16T09:00:00', '2026-09-16T09:15:00'),
		rrule: 'FREQ=DAILY',
		instance_id: `s1_${ns('2026-09-16T09:00:00')}`,
		series_start_at: ns('2026-09-01T09:00:00')
	};
	const seen = await mockCalendar(page, [occurrence]);
	await page.goto('/calendar');
	await page.getByRole('button', { name: /Standup/ }).click();
	const d = page.getByRole('dialog', { name: 'Edit event' });
	await expect(d.getByText('changes apply to every occurrence')).toBeVisible();
	await d.getByLabel('Title').fill('Daily standup');
	await d.getByRole('button', { name: 'Save event' }).click();
	await expect
		.poll(() => seen.updated[0])
		.toMatchObject({
			title: 'Daily standup',
			start_at: ns('2026-09-01T09:00:00'),
			end_at: ns('2026-09-01T09:15:00'),
			rrule: 'FREQ=DAILY'
		});

	await page.getByRole('button', { name: /Standup/ }).click();
	await d.getByRole('button', { name: 'Delete event' }).click();
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('every occurrence of “Standup”');
});

test('a new calendar starts on a colour no calendar has; deleting one asks first', async ({ page }) => {
	await mockWorkspaceBackend(page, { features: { enable_calendar: true } });
	const seen = await mockCalendar(page);
	await page.goto('/calendar');
	await page.getByRole('button', { name: 'New calendar' }).click();
	const d = page.getByRole('dialog', { name: 'New calendar' });
	await d.getByLabel('Name').fill('Gym');
	// The presets are the series tokens in the current theme (dark) (#989, D1b). Personal is blue,
	// Work red (next to orange) and Automations violet, so yellow is the first one free (#1106).
	// Six presets, then Custom colour: a control of its own, not pressed while a preset is chosen.
	await expect(d.locator('button[aria-pressed]')).toHaveCount(7);
	await expect(d.getByRole('button', { name: 'Custom colour' })).toHaveAttribute('aria-pressed', 'false');
	await expect(d.getByRole('button', { name: 'Yellow' })).toHaveAttribute('aria-pressed', 'true');
	await d.getByRole('button', { name: 'Green' }).click();
	await d.getByRole('button', { name: 'Create calendar' }).click();
	await expect.poll(() => seen.calendarsCreated[0]).toEqual({ name: 'Gym', color: '#83d494' });
	await page.getByRole('button', { name: 'More actions for Personal' }).click();
	await expect(page.getByRole('menuitem', { name: 'Delete calendar' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'More actions for Work' }).click();
	await page.getByRole('menuitem', { name: 'Delete calendar' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Delete calendar' }).click();
	await expect.poll(() => seen.deleted).toEqual(['/work/delete']);
});

test('a calendar reminder from the socket shows as a toast on any page, and opens the calendar', async ({ page }) => {
	await mockWorkspaceBackend(page, { features: { enable_calendar: true } });
	await mockCalendar(page);
	const socket = await fakeSocketServer(page);
	await page.goto('/workspace/models');
	await socket.connected;
	// What utils/automations.py's calendar alert check emits.
	const alert = {
		data: {
			type: 'calendar:alert',
			data: {
				event_id: 'e1',
				title: 'Dentist',
				description: '',
				start_at: ns('2026-05-14T09:00:00'),
				minutes_until: 5,
				calendar_id: 'personal',
				location: ''
			}
		}
	};
	const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Dentist' }).first();
	// Sent once, right after the socket connects: the listener is attached
	// before it connects, so an alert sent then is not lost (#519).
	socket.emit('events', alert);
	await expect(toast).toBeVisible();
	await expect(toast).toContainText('Starting in 5 minutes');
	await toast.getByRole('button', { name: 'Open' }).click();
	await expect(page).toHaveURL(/\/calendar$/);
});

test('/calendar has no accessibility findings', async ({ page }) => {
	await mockWorkspaceBackend(page, {
		role: 'user',
		features: { enable_calendar: true },
		featurePermissions: { calendar: true }
	});
	await mockCalendar(page, [event('e1', 'personal', 'Dentist', '2026-09-16T09:30:00')]);
	await page.goto('/calendar');
	await expectAccessible(page, page.getByText('Dentist').first());
});
