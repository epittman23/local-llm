import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { parseContextReading } from '@/lib/chat/contextMeter';
import { parseSubagents } from '@/lib/chat/subagents';
import { parsePlan } from '@/lib/chat/tasks';
import { parseWorkspaceListing } from '@/lib/chat/workspaceTree';
import { ChatSidebar, ChatSidebarButton } from './ChatSidebar';
import { downloadWorkspace } from './workspaceDownload';

vi.mock('./workspaceDownload', () => ({ downloadWorkspace: vi.fn(async () => undefined) }));

afterEach(cleanup);

const PLAN = parsePlan([
	{ id: '1', content: 'Load the data', status: 'completed' },
	{ id: '2', content: 'Fit the model', status: 'in_progress' }
]);
const now = Math.floor(Date.now() / 1000);
const AGENTS = parseSubagents([
	{ id: 's1', task: 'Read the survey', mode: 'foreground', state: 'running', started_at: now - 60, duration: 60 }
]);
const READING = parseContextReading({ used: 40000, window: 65536, threshold: 52000, breakdown: { messages: 40000 } });

const agents = (rows = AGENTS) => ({
	rows,
	running: rows.filter((r) => r.state === 'running').length,
	loading: false,
	failed: false,
	error: null,
	retrying: false,
	refetch: vi.fn()
});
const files = (saved: boolean) => ({
	saved,
	folders: { '': { status: 'loading' as const } },
	expanded: new Set<string>(),
	refreshing: false,
	toggle: vi.fn(),
	retry: vi.fn(),
	refresh: vi.fn()
});

function show(props: Partial<ComponentProps<typeof ChatSidebar>> = {}) {
	const on = { onGo: vi.fn(), onAskFiles: vi.fn(), onFocused: vi.fn() };
	const element = (more: Partial<ComponentProps<typeof ChatSidebar>> = {}) => (
		<TooltipProvider>
			<ChatSidebar
				open
				onClose={vi.fn()}
				chatId="c1"
				at={null}
				asked={1}
				onGo={on.onGo}
				plan={PLAN}
				generating
				agents={agents()}
				onOpenAgent={vi.fn()}
				onStopAgent={vi.fn(async () => undefined)}
				files={files(true)}
				workspace
				filesAsked={false}
				onAskFiles={on.onAskFiles}
				focusPath={null}
				onFocused={on.onFocused}
				onOpenFile={vi.fn()}
				context={READING}
				changed={0}
				controls={<div data-testid="controls-panel" />}
				{...props}
				{...more}
			/>
		</TooltipProvider>
	);
	const view = render(element());
	return { ...on, again: (more: Partial<ComponentProps<typeof ChatSidebar>>) => view.rerender(element(more)) };
}

const sections = () => screen.queryAllByRole('region').map((r) => r.querySelector('h3')?.textContent);
const section = (name: string) => screen.getByRole('region', { name });
const file = (name: string) => ({ name, kind: 'file', size: 120, mtime: 0 });
const listed = (names: string[]) => ({
	...files(true),
	folders: {
		'': {
			status: 'done' as const,
			listing: parseWorkspaceListing({ path: '/workspace', entries: names.map(file), truncated: false }, ''),
			refreshing: false,
			error: null
		}
	}
});

describe('ChatSidebar', () => {
	it('is one side panel named "Activity": Plan, Agents, Files and Context in that order, then Controls', () => {
		show();
		const panel = screen.getByRole('complementary', { name: 'Activity' });
		expect(screen.getByRole('heading', { level: 2, name: 'Activity' })).toBeInTheDocument();
		expect(sections()).toEqual(['Plan', 'Agents', 'Files', 'Context']);
		expect(within(panel).getAllByRole('button').at(-1)).toHaveAccessibleName('Controls Defaults');
	});

	it('leaves out what the chat is known not to have, and says what will be here when that is everything (STA-3)', () => {
		show({ plan: [], agents: agents([]), files: files(false), context: null });
		expect(sections()).toEqual([]);
		expect(screen.getByRole('heading', { name: 'Nothing here yet' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /^Controls/ })).toBeInTheDocument();
		cleanup();
		show({ plan: [], agents: agents([]), files: files(false) });
		expect(sections()).toEqual(['Context']);
		expect(screen.queryByRole('heading', { name: 'Nothing here yet' })).toBeNull();
	});

	it('keeps a section that is loading or failed, which is not known to be empty', () => {
		show({ agents: { ...agents([]), loading: true } });
		expect(section('Agents')).toContainElement(screen.getByTestId('agents-loading'));
		cleanup();
		const failed = { ...agents([]), failed: true };
		show({ agents: failed });
		fireEvent.click(within(section('Agents')).getByRole('button', { name: 'Try again' }));
		expect(failed.refetch).toHaveBeenCalledTimes(1);
	});

	it('shows the whole plan and how far it is', () => {
		show();
		expect(section('Plan')).toHaveTextContent('1 of 2 done');
		const items = within(section('Plan')).getAllByRole('listitem');
		expect(items.map((li) => li.dataset.status)).toEqual(['completed', 'in_progress']);
		expect(items[1]).toHaveAttribute('aria-current', 'step');
	});

	it('shows a step left in progress as to do when no reply is running (planAtRest)', () => {
		show({ generating: false });
		const items = within(section('Plan')).getAllByRole('listitem');
		expect(items.map((li) => li.dataset.status)).toEqual(['completed', 'pending']);
		expect(items[1]).not.toHaveAttribute('aria-current');
	});

	it('shows the first sub-agents and every running one, and the rest on Show all', () => {
		const rows = parseSubagents(
			[0, 1, 2, 3, 4, 5].map((i) => ({
				id: `s${i}`,
				task: `Task ${i}`,
				mode: 'background',
				state: i === 5 ? 'running' : 'done',
				started_at: now - i,
				duration: 1
			}))
		);
		show({ agents: agents(rows) });
		expect(section('Agents')).toHaveTextContent('1 running');
		expect(screen.getAllByTestId('subagent-row')).toHaveLength(5);
		expect(screen.getByRole('button', { name: 'Stop Task 5' })).toBeInTheDocument();
		const more = screen.getByRole('button', { name: 'Show all 6' });
		fireEvent.click(more);
		expect(screen.getAllByTestId('subagent-row')).toHaveLength(6);
		fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
		expect(screen.getAllByTestId('subagent-row')).toHaveLength(5);
	});

	it('keeps a sub-agent shown while it ran, so its end is seen and the focus stays', () => {
		const list = (last: string) =>
			agents(
				parseSubagents(
					[0, 1, 2, 3, 4, 5].map((i) => ({
						id: `s${i}`,
						task: `Task ${i}`,
						mode: 'background',
						state: i === 5 ? last : 'done',
						started_at: now - i,
						duration: 1
					}))
				)
			);
		const { again } = show({ agents: list('running') });
		const row = screen.getByRole('button', { name: /^Task 5/ });
		row.focus();
		again({ agents: list('cancelled') });
		expect(screen.getAllByTestId('subagent-row')).toHaveLength(5);
		expect(row).toHaveFocus();
	});

	it('does not say a chat that is loading has nothing', () => {
		const empty = { plan: [], agents: agents([]), files: files(false), context: null };
		const { again } = show({ ...empty, loading: true });
		expect(screen.queryByRole('heading', { name: 'Nothing here yet' })).toBeNull();
		expect(screen.getByTestId('activity-loading')).toBeInTheDocument();
		again({ loading: false });
		expect(screen.getByRole('heading', { name: 'Nothing here yet' })).toBeInTheDocument();
	});

	it('shortens the files again with a folder open past the first ones, and starts whole when opened so', () => {
		const names = Array.from({ length: 10 }, (_, i) => `f${i}`);
		const open = { ...listed(names), expanded: new Set(['/workspace/f9']) };
		show({ filesAsked: true, files: open });
		expect(screen.getAllByTestId('workspace-entry')).toHaveLength(10);
		fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
		expect(screen.getAllByTestId('workspace-entry')).toHaveLength(8);
		fireEvent.click(screen.getByRole('button', { name: 'Show all 10' }));
		expect(screen.getAllByTestId('workspace-entry')).toHaveLength(10);
	});

	it('asks before it lists the files, which may start the sandbox, and keeps the focus in the section', () => {
		const { onAskFiles, again } = show();
		expect(screen.queryByTestId('files-loading')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: /^Show files Starts the chat's sandbox/ }));
		expect(onAskFiles).toHaveBeenCalledTimes(1);
		expect(within(section('Files')).getByRole('heading', { name: 'Files' })).toHaveFocus();
		again({ filesAsked: true });
		expect(screen.getByTestId('files-loading')).toBeInTheDocument();
	});

	it('has no Files where code cannot run, or on a chat that is not saved', () => {
		show({ workspace: false });
		expect(sections()).toEqual(['Plan', 'Agents', 'Context']);
		cleanup();
		show({ files: files(false) });
		expect(sections()).toEqual(['Plan', 'Agents', 'Context']);
	});

	it('shows the first files, and all of them to come back to one further down', async () => {
		const names = Array.from({ length: 10 }, (_, i) => `f${i}.py`);
		show({ filesAsked: true, files: listed(names) });
		expect(screen.getAllByTestId('workspace-entry')).toHaveLength(8);
		fireEvent.click(screen.getByRole('button', { name: 'Show all 10' }));
		expect(screen.getAllByTestId('workspace-entry')).toHaveLength(10);
		cleanup();
		const { onFocused } = show({ filesAsked: true, files: listed(names), focusPath: '/workspace/f9.py' });
		await waitFor(() => expect(screen.getByRole('button', { name: /^f9\.py/ })).toHaveFocus());
		expect(onFocused).toHaveBeenCalled();
	});

	it("downloads from Files through the chat's workspace", () => {
		show({ filesAsked: true, files: listed(['fit.py']) });
		fireEvent.click(screen.getByRole('button', { name: 'Download fit.py' }));
		expect(downloadWorkspace).toHaveBeenCalledWith('', 'c1', '/workspace/fit.py', 'file');
	});

	it('breaks the context down once something has been measured', () => {
		show();
		expect(section('Context')).toHaveTextContent('40,000 of 52,000 tokens (76%)');
		cleanup();
		show({ context: null });
		expect(sections()).toEqual(['Plan', 'Agents', 'Files']);
	});

	it('goes to Controls from its row and back, the focus following (NAV-4)', () => {
		const { onGo, again } = show({ changed: 2 });
		const row = screen.getByRole('button', { name: 'Controls 2 changed' });
		row.focus();
		fireEvent.click(row);
		expect(onGo).toHaveBeenLastCalledWith('controls');
		again({ at: 'controls' });
		expect(screen.getByRole('heading', { level: 2, name: 'Controls' })).toHaveFocus();
		expect(screen.getByRole('complementary', { name: 'Activity' })).toContainElement(
			screen.getByTestId('controls-panel')
		);
		expect(sections()).toEqual([]);
		const back = screen.getByRole('button', { name: 'Back to Activity' });
		back.focus();
		fireEvent.click(back);
		expect(onGo).toHaveBeenLastCalledWith();
		again({ at: null });
		expect(screen.getByRole('button', { name: 'Controls 2 changed' })).toHaveFocus();
	});
});

describe('ChatSidebarButton', () => {
	const button = (props: Partial<ComponentProps<typeof ChatSidebarButton>> = {}) => {
		const onClick = vi.fn();
		render(
			<TooltipProvider>
				<ChatSidebarButton running={0} changed={0} open={false} phone={false} onClick={onClick} {...props} />
			</TooltipProvider>
		);
		return { onClick, el: screen.getByTestId('chat-sidebar-button') };
	};

	it('is "Activity" with no badge, pressed while open, and opens on a click', () => {
		const { onClick, el } = button({ open: true });
		expect(el).toHaveAccessibleName('Activity');
		expect(el).toHaveAttribute('aria-pressed', 'true');
		expect(screen.queryByTestId('chat-sidebar-badge')).toBeNull();
		fireEvent.click(el);
		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it('counts running sub-agents in its name and badge, and says how many parameters changed, on a phone too', () => {
		const { el } = button({ running: 2, changed: 3, phone: true });
		expect(el).toHaveAccessibleName('2 agents running');
		expect(el).toHaveAttribute('aria-description', 'Controls: 3 changed');
		expect(screen.getByTestId('chat-sidebar-badge')).toHaveTextContent('2');
		expect(screen.getByTestId('controls-changed')).toBeInTheDocument();
		expect(el).toHaveAttribute('data-size', 'default');
	});
});
