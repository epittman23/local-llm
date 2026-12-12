import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { getChatSubagents } from '@/lib/apis/chats';
import { isTemporaryChatId } from '@/lib/chat/request';
import {
	applySubagentChange,
	mergeSubagents,
	parseSubagents,
	runningCount,
	type Subagent,
	type SubagentChange
} from '@/lib/chat/subagents';
import { useAuthStore } from '@/lib/stores/authStore';

/** While any sub-agent runs the list is fetched this often, beside the events (the plan's fallback). */
export const SUBAGENTS_POLL_MS = 10_000;

export const subagentsKey = (chatId: string | null) => ['chat-subagents', chatId] as const;

/**
 * A `chat:subagents` event for the chat on screen: the row changes at once,
 * then the list is fetched again for what the event does not carry (the last
 * step, a sub-agent that just started).
 */
export function applySubagentEvent(client: QueryClient, chatId: string, change: SubagentChange) {
	client.setQueryData<Subagent[]>(subagentsKey(chatId), (rows) => (rows ? applySubagentChange(rows, change) : rows));
	void client.invalidateQueries({ queryKey: subagentsKey(chatId) });
}

/**
 * The sub-agents of the chat on screen, newest first (the Agents tab). A
 * saved chat's list is fetched when it opens, so the header can say whether
 * it has any; another chat's is another query, so a chat switch starts
 * clean. A refetch keeps a row's last reading where the server has none.
 */
export function useSubagents(chatId: string | null) {
	const token = useAuthStore((s) => s.token) ?? '';
	const client = useQueryClient();
	const enabled = Boolean(chatId) && !isTemporaryChatId(chatId ?? '');
	const query = useQuery({
		queryKey: subagentsKey(chatId),
		enabled,
		queryFn: async () =>
			mergeSubagents(
				client.getQueryData<Subagent[]>(subagentsKey(chatId)),
				parseSubagents(await getChatSubagents(token, chatId ?? ''))
			),
		refetchInterval: (q) => (runningCount(q.state.data ?? []) ? SUBAGENTS_POLL_MS : false)
	});
	const rows = query.data ?? [];
	return {
		rows,
		running: runningCount(rows),
		loading: enabled && query.isPending,
		failed: query.isError && !query.data,
		error: query.error,
		retrying: query.isFetching,
		refetch: () => void query.refetch()
	};
}
