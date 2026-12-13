import { useNavigate } from 'react-router';
import { toastFailure } from '@/components/common/failureToast';
import { SidePanel } from '@/components/layout/SidePanel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { stopTasksByChatId } from '@/lib/apis';
import type { WorkspaceEntry } from '@/lib/chat/workspaceTree';
import { useAuthStore } from '@/lib/stores/authStore';
import { AgentsList } from './AgentsList';
import { FilesList } from './FilesList';
import type { useSubagents } from './useSubagents';
import type { useWorkspaceFiles } from './useWorkspaceFiles';
import { downloadWorkspace } from './workspaceDownload';

export type WorkspaceTab = 'agents' | 'files';

/**
 * The Workspace panel (docs/plans/chat-visibility.md): the side panel's third
 * occupant beside the canvas and Controls (CNV-2), with a tab per view of what
 * the chat's agents do. Agents lists its sub-agents; Files, for a saved chat,
 * is its workspace folder. The open tab is the page's, so coming back from a
 * file in the canvas finds Files as it was left.
 */
export function WorkspacePanel({
	open,
	onClose,
	chatId,
	tab,
	onTab,
	agents,
	files,
	focusPath,
	onFocused,
	onOpenFile
}: {
	open: boolean;
	onClose: () => void;
	chatId: string | null;
	tab: WorkspaceTab;
	onTab: (tab: WorkspaceTab) => void;
	agents: ReturnType<typeof useSubagents>;
	files: ReturnType<typeof useWorkspaceFiles>;
	/** The row to focus when Files shows, once: the file that was open in the canvas. */
	focusPath: string | null;
	onFocused: () => void;
	onOpenFile: (entry: WorkspaceEntry) => void;
}) {
	const navigate = useNavigate();
	const token = useAuthStore((s) => s.token) ?? '';
	const stop = async (id: string) => {
		try {
			// The task-stop path a reply's own Stop uses: the parent gets the cancellation as the delegation's result.
			await stopTasksByChatId(token, id);
		} catch (error) {
			toastFailure("Couldn't stop the sub-agent", error);
			return;
		}
		agents.refetch();
	};
	const shown = files.saved ? tab : 'agents';
	return (
		<SidePanel
			open={open}
			onClose={onClose}
			title="Workspace"
			storageKey="sidePanel.workspace"
			defaultWidth={384}
			minWidth={320}
		>
			<Tabs
				value={shown}
				onValueChange={(value) => onTab(value === 'files' ? 'files' : 'agents')}
				className="min-h-0 flex-1 gap-0"
			>
				<TabsList variant="line" className="mx-4 shrink-0 justify-start pointer-coarse:min-h-11">
					<TabsTrigger value="agents" className="flex-none pointer-coarse:min-h-11">
						Agents
					</TabsTrigger>
					{files.saved && (
						<TabsTrigger value="files" className="flex-none pointer-coarse:min-h-11">
							Files
						</TabsTrigger>
					)}
				</TabsList>
				{/* A list that scrolls keeps room inside its edge for the focus outline (A11Y-1). */}
				<TabsContent value="agents" className="min-h-0 overflow-y-auto px-3 py-2">
					<AgentsList
						rows={agents.rows}
						loading={agents.loading}
						failed={agents.failed}
						error={agents.error}
						retrying={agents.retrying}
						onRetry={agents.refetch}
						onOpen={(id) => navigate(`/c/${id}`)}
						onStop={stop}
					/>
				</TabsContent>
				{files.saved && (
					<TabsContent value="files" className="min-h-0 overflow-x-hidden overflow-y-auto px-3 py-2">
						<FilesList
							folders={files.folders}
							expanded={files.expanded}
							refreshing={files.refreshing}
							focusPath={focusPath}
							onFocused={onFocused}
							onToggle={files.toggle}
							onRetry={files.retry}
							onRefresh={files.refresh}
							onOpen={onOpenFile}
							onDownload={(path, kind) => downloadWorkspace(token, chatId ?? '', path, kind)}
						/>
					</TabsContent>
				)}
			</Tabs>
		</SidePanel>
	);
}
