import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The bubble a user's message sits in (UserMessage.svelte's, with "Chat
 * Bubble UI" on). The chat draws its own messages in it, and Answers draws a
 * benchmark prompt in it, so the prompt reads as though a user wrote it.
 */
export function UserBubble({ children, className }: { children: ReactNode; className?: string }) {
	return (
		<div className={cn('bg-muted max-w-[90%] rounded-3xl px-4 py-2', className)} dir="auto">
			{children}
		</div>
	);
}
