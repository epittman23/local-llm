/**
 * Skills picked with `/` in the chat box (docs/plans/skills.md, Phase 1).
 *
 * The box keeps them as chips, apart from the text, and puts one
 * `</id|Name>` tag per skill in front of the message when it is sent. The
 * backend reads those tags from the latest user message only
 * (`extract_skill_ids_from_messages`), loads each skill whole for that turn,
 * and strips them before the model sees the text. A sent message shows its
 * tags as chips again (`splitSkillTags`), never as markup.
 */

export type PickedSkill = { id: string; name: string };

/** The backend's skill-id charset (`[a-z0-9_-]+`, checked on create). */
const SKILL_ID = /^[a-z0-9_-]+$/;
/** One tag at the start of the text, and the spaces after it. Labels hold no `<` or `>`, as the backend's pattern requires. */
const LEADING_TAG = /^<\/([a-z0-9_-]+)\|([^<>]*)>[ \t]*/;

/** The tags for `skills`, in order, then one space; empty for none. Ids outside the charset are left out, since the backend would not read them. */
export function skillTagPrefix(skills: PickedSkill[]): string {
	const tags = skills
		.filter((s) => SKILL_ID.test(s.id))
		.map((s) => `</${s.id}|${(s.name || s.id).replace(/[<>]/g, '')}>`)
		.join('');
	return tags ? `${tags} ` : '';
}

/** The skill tags at the start of a message, and the text after them. Tags elsewhere in the text are left as they are. */
export function splitSkillTags(content: string): { skills: PickedSkill[]; text: string } {
	const skills: PickedSkill[] = [];
	let text = content;
	for (let m = LEADING_TAG.exec(text); m; m = LEADING_TAG.exec(text)) {
		skills.push({ id: m[1], name: m[2] || m[1] });
		text = text.slice(m[0].length);
	}
	return { skills, text };
}
