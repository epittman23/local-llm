import { RowButton } from '@/components/ui/row-button';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import type { ChatModel } from './useModels';

type Suggestion = { content: string; title?: string[] };

/** A new chat's greeting, above its message box: the person, not the model, which the row under the box names. */
export function ChatGreeting({ temporary }: { temporary: boolean }) {
	const name = useAuthStore((s) => s.user?.name);
	return (
		<div className="mx-auto w-full max-w-3xl px-6 pt-8 pb-6 text-center">
			<h1 className="text-heading break-words">{name ? `Welcome, ${name}` : 'Welcome'}</h1>
			{temporary && (
				<p className="text-foreground-muted mt-2">
					Temporary chat: this chat won't appear in history and your messages will not be saved.
				</p>
			)}
		</div>
	);
}

/** The model's suggested prompts, else the server's defaults: the first six in their own order (#927), or nothing. */
export function ChatSuggestions({
	model,
	onSelect
}: {
	model: ChatModel | undefined;
	onSelect: (prompt: string) => void;
}) {
	const defaults = useConfigStore(
		(s) => (s.config as { default_prompt_suggestions?: Suggestion[] } | null)?.default_prompt_suggestions
	);
	const suggestions = (model?.info?.meta?.suggestion_prompts ?? defaults ?? []).slice(0, 6);
	if (!suggestions.length) return null;
	return (
		<ul aria-label="Suggested prompts" className="mx-auto grid w-full max-w-3xl gap-1 px-2.5 sm:grid-cols-2">
			{suggestions.map((s: Suggestion, i: number) => (
				<li key={i}>
					<RowButton className="flex flex-col items-start px-3 py-2" onClick={() => onSelect(s.content)}>
						<span className="line-clamp-1 font-medium">{s.title?.[0] ?? s.content}</span>
						{s.title?.[1] && <span className="text-foreground-muted text-dense line-clamp-1">{s.title[1]}</span>}
					</RowButton>
				</li>
			))}
		</ul>
	);
}
