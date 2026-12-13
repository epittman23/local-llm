import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
	const onTab = vi.fn();
	render(
		<TooltipProvider>
			<ChatSidebar
				open
				onClose={vi.fn()}
				chatId="c1"
				tab="plan"
				onTab={onTab}
				plan={PLAN}
				generating
				agents={agents()}
				onOpenAgent={vi.fn()}
				onStopAgent={vi.fn(async () => undefined)}
				files={files(true)}
				workspace
				focusPath={null}
				onFocused={vi.fn()}
				onOpenFile={vi.fn()}
				context={READING}
				controls={<div data-testid="controls-panel" />}
				{...props}
			/>
		</TooltipProvider>
	);
	return { onTab };
}

const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent);
const selected = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;

describe('ChatSidebar', () => {
	it('is one side panel named "Chat sidebar", with Plan, Agents, Files, Context and Controls in that order', () => {
		show();
		expect(screen.getByRole('complementary', { name: 'Chat sidebar' })).toBeInTheDocument();
		expect(screen.getByRole('heading', { level: 2, name: 'Chat sidebar' })).toBeInTheDocument();
		expect(tabNames()).toEqual(['Plan', 'Agents', 'Files', 'Context', 'Controls']);
		// The row scrolls sideways when five tabs do not fit, so the page never does (LAY-4).
		expect(screen.getByTestId('chat-sidebar-tabs').className).toContain('overflow-x-auto');
	});

	it('shows the tab it is given and asks for the one chosen', () => {
		const { onTab } = show({ tab: 'agents' });
		expect(selected()).toBe('Agents');
		expect(screen.getByRole('button', { name: /^Read the survey/ })).toBeInTheDocument();
		fireEvent.mouseDown(screen.getByRole('tab', { name: 'Context' }), { button: 0 });
		expect(onTab).toHaveBeenCalledWith('context');
	});

	it('has no Files tab on a chat that is not saved, and shows Plan in its place', () => {
		show({ tab: 'files', files: files(false) });
		expect(tabNames()).toEqual(['Plan', 'Agents', 'Context', 'Controls']);
		expect(selected()).toBe('Plan');
	});

	it('shows the whole plan on Plan, and says what belongs there when there is none (STA-3)', () => {
		show();
		const items = screen.getAllByRole('listitem');
		expect(items.map((li) => li.dataset.status)).toEqual(['completed', 'in_progress']);
		expect(items[1]).toHaveAttribute('aria-current', 'step');
		cleanup();
		show({ plan: [] });
		expect(screen.getByRole('heading', { name: 'No plan yet' })).toBeInTheDocument();
		expect(screen.getByText(/For a task of several steps, the model makes a plan/)).toBeInTheDocument();
	});

	it('says the chat has no sub-agents on Agents when it has none', () => {
		show({ tab: 'agents', agents: agents([]) });
		expect(screen.getByRole('heading', { name: 'No sub-agents in this chat yet' })).toBeInTheDocument();
	});

	it('says a chat where code cannot run has no workspace, and lists one where it can', () => {
		show({ tab: 'files', workspace: false });
		expect(screen.getByRole('heading', { name: 'This chat has no workspace' })).toBeInTheDocument();
		cleanup();
		show({ tab: 'files' });
		expect(screen.queryByRole('heading', { name: 'This chat has no workspace' })).toBeNull();
		expect(screen.getByTestId('files-loading')).toBeInTheDocument();
	});

	it('breaks the context down on Context, and says when nothing has been measured', () => {
		show({ tab: 'context' });
		expect(screen.getByTestId('context-breakdown')).toHaveTextContent('40,000 of 65,536 tokens (61%)');
		cleanup();
		show({ tab: 'context', context: null });
		expect(screen.getByRole('heading', { name: 'Nothing measured yet' })).toBeInTheDocument();
	});

	it("holds the chat's Controls on its own tab", () => {
		show({ tab: 'controls' });
		expect(screen.getByRole('tabpanel', { name: 'Controls' })).toContainElement(screen.getByTestId('controls-panel'));
	});

	it('shows a step left in progress as to do when no reply is running (planAtRest)', () => {
		show({ generating: false });
		const items = screen.getAllByRole('listitem');
		expect(items.map((li) => li.dataset.status)).toEqual(['completed', 'pending']);
		expect(items[1]).not.toHaveAttribute('aria-current');
	});

	it("downloads from the Files tab through the chat's workspace", () => {
		const listing = parseWorkspaceListing(
			{ path: '/workspace', entries: [{ name: 'fit.py', kind: 'file', size: 120, mtime: 0 }], truncated: false },
			''
		);
		show({
			tab: 'files',
			files: { ...files(true), folders: { '': { status: 'done', listing, refreshing: false, error: null } } }
		});
		fireEvent.click(screen.getByRole('button', { name: 'Download fit.py' }));
		expect(downloadWorkspace).toHaveBeenCalledWith('', 'c1', '/workspace/fit.py', 'file');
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

	it('is "Chat sidebar" with no badge, pressed while open, and opens on a click', () => {
		const { onClick, el } = button({ open: true });
		expect(el).toHaveAccessibleName('Chat sidebar');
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
