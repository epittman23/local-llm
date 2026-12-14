import { Bot, X } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';

const HIDDEN = 'subagent-banner-hidden:';

/** Whether the note was closed in this chat during this browser session. */
export function subagentBannerHidden(chatId: string): boolean {
	try {
		return sessionStorage.getItem(HIDDEN + chatId) === '1';
	} catch {
		return false;
	}
}

/** Keeps the note closed in this chat for the rest of the browser session. */
export function hideSubagentBanner(chatId: string): void {
	try {
		sessionStorage.setItem(HIDDEN + chatId, '1');
	} catch {
		// Storage refused: the note is closed until the page reloads.
	}
}

/**
 * Says, just above a sub-agent's message box, whose sub-agent it is, with a
 * way back to that chat (docs/plans/chat-visibility.md, Phase 3). While it
 * runs, a message sent here reaches it before its next step; once it has
 * ended, its chat takes messages like any other, and the parent is not told
 * of them. Its close button hides it in that chat for the browser session.
 */
export function SubagentBanner({
	parentChatId,
	parentTitle,
	running,
	onClose
}: {
	parentChatId: string;
	/** Null until it loads, or when it cannot be read. */
	parentTitle: string | null;
	running: boolean;
	onClose: () => void;
}) {
	return (
		<div
			className="border-border-divider bg-surface-1 rounded-panel text-dense mb-1.5 flex items-start gap-2 border py-1.5 pr-1.5 pl-3"
			data-testid="subagent-banner"
		>
			<Bot className="text-foreground-muted mt-1 size-4 shrink-0" aria-hidden />
			<p className="min-w-0 flex-1 py-0.5">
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
			<Button
				type="button"
				aria-label="Close the sub-agent note"
				variant="ghost"
				size="icon-xs"
				className="text-foreground-muted shrink-0 max-md:size-11"
				onClick={onClose}
			>
				<X className="size-3.5" />
			</Button>
		</div>
	);
}
