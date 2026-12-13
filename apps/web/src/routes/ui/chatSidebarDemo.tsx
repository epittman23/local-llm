import { useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { panelMode } from '@/components/layout/SidePanel';
import type { ContextReading } from '@/lib/chat/contextMeter';
import type { Subagent } from '@/lib/chat/subagents';
import type { PlanStep } from '@/lib/chat/tasks';
import type { ChatPanelTab } from '@/lib/stores/uiStore';
import { ChatSidebar, ChatSidebarButton } from '@/routes/chat/ChatSidebar';
import { SAMPLE_FOLDERS } from './filesDemo';

const noop = () => {};
/** The hooks' callbacks return nothing, by their types. */
const none = () => undefined;

/**
 * The real chat sidebar in a box of its own, with invented contents: its
 * button (with a running sub-agent's badge and the changed-parameters dot)
 * opens it, and each tab shows what a chat would. Its tab is the demo's own,
 * not the one this browser remembers for chats. It starts open only where it
 * would be a column, so a phone's /ui does not open on a full-screen sheet.
 */
export function ChatSidebarDemo({
	plan,
	agents,
	context
}: {
	plan: PlanStep[];
	agents: Subagent[];
	context: ContextReading | null;
}) {
	const row = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	// Opened by itself on loading, it leaves the focus (and the page's scroll) where they are; opened by hand, it takes it.
	const [byHand, setByHand] = useState(false);
	const [tab, setTab] = useState<ChatPanelTab>('agents');
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(['/workspace/data']));
	useLayoutEffect(() => {
		const space = row.current?.clientWidth || Number.POSITIVE_INFINITY;
		const wide = window.matchMedia?.('(min-width: 768px)').matches ?? true;
		if (panelMode(space, 320, wide) === 'column') setOpen(true);
	}, []);
	const running = agents.filter((a) => a.state === 'running').length;
	return (
		<div ref={row} className="border-border bg-background flex h-[30rem] overflow-hidden rounded-panel border">
			<div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
				<div className="flex items-center justify-end gap-2">
					<ChatSidebarButton running={0} changed={0} open={false} phone={false} onClick={noop} />
					<ChatSidebarButton
						running={running}
						changed={2}
						open={open}
						phone={false}
						onClick={() => {
							setByHand(true);
							setOpen(!open);
						}}
					/>
				</div>
				<p className="text-reading max-w-[60ch]">
					Left, the button on a chat with nothing running and the defaults kept; right, with a sub-agent running and two
					parameters changed. It opens the sidebar on the tab last shown.
				</p>
			</div>
			<ChatSidebar
				open={open}
				onClose={() => setOpen(false)}
				chatId="ui-chat"
				tab={tab}
				onTab={setTab}
				plan={plan}
				generating
				agents={{
					rows: agents,
					running,
					loading: false,
					failed: false,
					error: null,
					retrying: false,
					refetch: none
				}}
				onOpenAgent={() => toast.success("Opened the sub-agent's chat")}
				onStopAgent={async () => {
					toast.success('Stopped the sub-agent');
				}}
				files={{
					saved: true,
					folders: SAMPLE_FOLDERS,
					expanded: new Set(expanded),
					refreshing: false,
					toggle: (path) => {
						setExpanded((prev) => {
							const next = new Set(prev);
							if (!next.delete(path)) next.add(path);
							return next;
						});
						return undefined;
					},
					retry: none,
					refresh: () => {
						toast.success('Refreshed the files');
						return undefined;
					}
				}}
				workspace
				focusPath={null}
				onFocused={noop}
				onOpenFile={(entry) => toast.success(`Opened ${entry.name} in the canvas`)}
				context={context}
				storageKey="ui.chatSidebar"
				focusOnOpen={byHand}
				controls={
					<p className="text-foreground-muted px-4 text-body">
						The chat's Controls: its system prompt, files and parameters.
					</p>
				}
			/>
		</div>
	);
}
