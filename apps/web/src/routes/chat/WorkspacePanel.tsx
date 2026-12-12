import { useNavigate } from 'react-router';
import { toastFailure } from '@/components/common/failureToast';
import { SidePanel } from '@/components/layout/SidePanel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { stopTasksByChatId } from '@/lib/apis';
import { useAuthStore } from '@/lib/stores/authStore';
import { AgentsList } from './AgentsList';
import type { useSubagents } from './useSubagents';

/**
 * The Workspace panel (docs/plans/chat-visibility.md): the side panel's third
 * occupant beside the canvas and Controls (CNV-2), with a tab per view of what
 * the chat's agents do. Agents lists its sub-agents; Phase 4 adds a Files tab
 * beside it, for the chat's workspace folder.
 */
export function WorkspacePanel({
	open,
	onClose,
	agents
}: {
	open: boolean;
	onClose: () => void;
	agents: ReturnType<typeof useSubagents>;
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
	return (
		<SidePanel
			open={open}
			onClose={onClose}
			title="Workspace"
			storageKey="sidePanel.workspace"
			defaultWidth={384}
			minWidth={320}
		>
			<Tabs defaultValue="agents" className="min-h-0 flex-1 gap-0">
				<TabsList variant="line" className="mx-4 shrink-0 justify-start pointer-coarse:min-h-11">
					<TabsTrigger value="agents" className="flex-none pointer-coarse:min-h-11">
						Agents
					</TabsTrigger>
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
			</Tabs>
		</SidePanel>
	);
}
