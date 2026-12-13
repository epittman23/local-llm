import { Bot } from 'lucide-react';
import { Link } from 'react-router';

/**
 * Says, at the top of a sub-agent's chat, whose sub-agent it is, with a way
 * back to that chat (docs/plans/chat-visibility.md, Phase 3). While it runs, a
 * message sent here reaches it before its next step; once it has ended, its
 * chat takes messages like any other, and the parent is not told of them.
 */
export function SubagentBanner({
	parentChatId,
	parentTitle,
	running
}: {
	parentChatId: string;
	/** Null until it loads, or when it cannot be read. */
	parentTitle: string | null;
	running: boolean;
}) {
	return (
		<div
			className="border-border-divider bg-surface-1 rounded-panel text-dense flex items-start gap-2 border px-3 py-2"
			data-testid="subagent-banner"
		>
			<Bot className="text-foreground-muted mt-0.5 size-4 shrink-0" aria-hidden />
			<p className="min-w-0">
				Sub-agent of{' '}
				<Link to={`/c/${parentChatId}`} className="text-brand underline underline-offset-2 break-words">
					{parentTitle || 'its parent chat'}
				</Link>
				.{' '}
				<span className="text-foreground-muted">
					{running
						? 'A message you send now reaches it before its next step.'
						: 'Its parent chat is not told about messages you send here.'}
				</span>
			</p>
		</div>
	);
}
