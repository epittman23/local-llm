import { Sparkles } from 'lucide-react';
import type { PickedSkill } from '@/lib/chat/skillTags';

/**
 * The skills a sent user message was picked with (`/` in the chat box), as
 * small labels above its text. Read from the message's leading
 * `</id|Name>` tags (`splitSkillTags`), so the raw tag never shows. Not a
 * link: the skill may since have been deleted or unshared, and the label
 * says what was used, not where it is now.
 */
export function SkillChips({ skills }: { skills: PickedSkill[] }) {
	if (!skills.length) return null;
	return (
		<ul className="mb-1 flex flex-wrap gap-1.5" aria-label="Skills used">
			{skills.map((s) => (
				<li
					key={s.id}
					title={`Skill: ${s.name}`}
					className="bg-muted/50 text-foreground-muted flex max-w-56 items-center gap-1 rounded-xl border px-2 py-0.5 text-caption"
					data-testid="message-skill"
				>
					<Sparkles aria-hidden className="size-3" />
					<span className="truncate">{s.name}</span>
				</li>
			))}
		</ul>
	);
}
