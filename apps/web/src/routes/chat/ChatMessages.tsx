import {
	Check,
	ChevronLeft,
	ChevronRight,
	CircleStop,
	Copy,
	CornerDownRight,
	FileText,
	PlayCircle,
	RotateCcw
} from 'lucide-react';
import { type ReactNode, useContext, useState } from 'react';
import { Markdown } from '@/components/chat/markdown/Markdown';
import { ReplyOrb, ReplySteps } from '@/components/chat/ReplySteps';
import { UserBubble } from '@/components/chat/UserBubble';
import { Tip } from '@/components/common/Tip';
import { ProfileAvatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RowButton } from '@/components/ui/row-button';
import { type CanvasDocument, messageDocuments, UUID } from '@/lib/chat/documents';
import type { CodeRunner } from '@/lib/chat/codeRun';

import {
	canContinue,
	cutOffReason,
	type History,
	type Message,
	messagesList,
	replyColumns,
	showBranch,
	siblingsOf
} from '@/lib/chat/history';
import { type ChatPrefs, chatPrefs } from '@/lib/chat/prefs';
import { splitSkillTags } from '@/lib/chat/skillTags';
import { citationsOf, sourceIdsOf, stripCitations } from '@/lib/chat/sources';
import { WEBUI_API_BASE_URL } from '@/lib/constants';
import { removeAllDetails } from '@/lib/markdown/content';
import { useAuthStore } from '@/lib/stores/authStore';
import { useCopy } from '@/lib/ui/useCopy';
import { cn } from '@/lib/utils';
import { shownTime } from '@/lib/utils/dates';
import { ErrorReply } from './ErrorReply';
import { SkillChips } from './SkillChips';
import { modelImage } from './ModelSelector';
import { StatusLine } from './StatusLine';
import { useChatPrefs } from './useChatPrefs';
import { CanvasContext } from './canvas/CanvasContext';
import { DocumentCard } from './canvas/DocumentCard';
import { useModels } from './useModels';

/** What a message's extra actions are told about it (see MessageActions.tsx). */
export type ExtraActionsContext = {
	isLast: boolean;
	/** The reply is only an error: rating, reading aloud and editing are left out. */
	errorOnly?: boolean;
	/** The reply was stopped or cut off: its labelled Continue and Regenerate sit under it instead. */
	cutOff?: boolean;
};

export type MessageHandlers = {
	onBranch: (history: History) => void;
	onRegenerate: (m: Message) => void;
	onFollowUp: (text: string) => void;
	onSourceClick?: (m: Message, id: string | number) => void;
	onToolCallResolved?: () => void;
	/** Extra per-message actions (rating, generation info, and a "More actions" menu), see MessageActions.tsx. */
	extraActions?: (m: Message, ctx: ExtraActionsContext) => ReactNode;
	/** Shown under a message's actions (the rating form). */
	below?: (m: Message) => ReactNode;
	/** Whether a model cites its sources (its `citations` capability); `[n]` markers are removed when not. */
	citationsFor?: (modelId: string | undefined) => boolean;
	/** Replaces the Regenerate button (the regenerate menu). */
	regenerate?: (m: Message) => ReactNode;
	/** Replaces a message's body while it is being edited. */
	editing?: (m: Message) => ReactNode | null;
	/** A python code block's Run button in a reply (lib/chat/codeRun.ts); none when the server has no runner. */
	onRun?: CodeRunner;
	/** Regenerates a reply from a labelled button (a failed reply's Retry, a stopped reply's Regenerate); not offered without it. */
	onRetry?: (m: Message) => void;
	/** Continues a stopped or cut-off reply from its labelled button; not offered without it. */
	onContinue?: (m: Message) => void;
	/** A failed reply's "Try another model": opens the model picker. Not offered without it. */
	onTryAnotherModel?: () => void;
};

/**
 * "‹ 2/3 ›" between regenerations or edits of a message. `ids` narrows it to
 * one model's own versions in a side-by-side turn (#945).
 */
function SiblingNav({
	history,
	message,
	onBranch,
	ids
}: {
	history: History;
	message: Message;
	onBranch: (h: History) => void;
	ids?: string[];
}) {
	const siblings = ids ?? siblingsOf(history, message);
	if (siblings.length < 2) return null;
	const i = siblings.indexOf(message.id);
	const go = (j: number) => onBranch(showBranch(history, siblings[Math.max(0, Math.min(siblings.length - 1, j))]));
	return (
		<div className="text-muted-foreground flex items-center text-xs" aria-label="Versions">
			<Button
				type="button"
				aria-label="Previous version"
				variant="ghost"
				size="icon-sm"
				disabled={i <= 0}
				onClick={() => go(i - 1)}
			>
				<ChevronLeft className="size-3.5" />
			</Button>
			<span>
				{i + 1}/{siblings.length}
			</span>
			<Button
				type="button"
				aria-label="Next version"
				variant="ghost"
				size="icon-sm"
				disabled={i >= siblings.length - 1}
				onClick={() => go(i + 1)}
			>
				<ChevronRight className="size-3.5" />
			</Button>
		</div>
	);
}

/** Copy for a message: the icon turns to a check and the name says "Copied" for 1.5 s; a refused copy says so (#942, FBK-3). */
function CopyButton({ text, className }: { text: string; className?: string }) {
	const { copied, copy } = useCopy();
	const name = copied ? 'Copied' : 'Copy';
	return (
		<Tip content={name}>
			<Button
				type="button"
				aria-label={name}
				variant="ghost"
				size="icon-sm"
				className={className}
				onClick={() => void copy(text, 'message')}
			>
				{copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
			</Button>
		</Tip>
	);
}

/**
 * A message's attachments: a picture or a chip each. One the chat has as a canvas document opens it (NAV-4: focus
 * returns here when the canvas closes); a pasted picture with no file id stays as it is.
 */
function Attachment({
	file: f,
	documents
}: {
	file: NonNullable<Message['files']>[number];
	documents: CanvasDocument[];
}) {
	const canvas = useContext(CanvasContext);
	const doc = f.id ? documents.find((d) => d.id === f.id) : undefined;
	const open = doc && canvas ? () => canvas.open(doc.id) : undefined;
	const current = doc && canvas?.openId === doc.id ? 'true' : undefined;
	// An image is shown from this server or inline data only: a URL in a message's files (an imported chat)
	// must not make the page load a third party's image. Anything else falls through to a chip.
	const imageSrc = f.url?.startsWith('data:image/')
		? f.url
		: typeof f.id === 'string' && UUID.test(f.id)
			? `${WEBUI_API_BASE_URL}/files/${encodeURIComponent(f.id)}/content`
			: null;
	if ((f.type === 'image' || (f.content_type ?? '').startsWith('image/')) && imageSrc) {
		const picture = <img src={imageSrc} alt={f.name ?? ''} className="max-h-60 rounded-xl" />;
		return open ? (
			<RowButton
				className="w-auto shrink-0 rounded-xl"
				aria-label={`Open ${f.name ?? 'image'}`}
				aria-current={current}
				onClick={open}
			>
				{picture}
			</RowButton>
		) : (
			picture
		);
	}
	const chip = (
		<>
			<FileText className="size-4" />
			<span className="max-w-60 truncate">{f.name ?? 'File'}</span>
		</>
	);
	return open ? (
		<RowButton
			className="flex w-auto items-center gap-2 rounded-xl border px-3 py-2 text-sm"
			aria-label={`Open ${f.name ?? 'file'}`}
			aria-current={current}
			onClick={open}
		>
			{chip}
		</RowButton>
	) : (
		<div className="flex items-center gap-2 rounded-xl border px-3 py-2 text-sm">{chip}</div>
	);
}

function Attachments({ files, documents }: { files: NonNullable<Message['files']>; documents: CanvasDocument[] }) {
	return (
		<div className="flex flex-wrap justify-end gap-2">
			{files.map((f, i) => (
				<Attachment key={i} file={f} documents={documents} />
			))}
		</div>
	);
}

// A11Y-4 (#902): a message's actions are always there, muted at rest and
// strong while the message is hovered or holds focus; never hidden until hover.
const ACTION_ROW =
	'text-foreground-muted group-focus-within:text-foreground-strong group-hover:text-foreground-strong flex flex-wrap items-center gap-0.5 transition-colors duration-(--motion-fast) pointer-coarse:gap-0';

/**
 * Ports chat/Messages/UserMessage.svelte: the prompt as a bubble (or, with
 * "Chat Bubble UI" off, beside the user's picture and name, like a reply),
 * its attachments, versions and actions. Markdown unless the user turned
 * that off for their own messages.
 */
function UserMessage({
	history,
	message,
	h,
	prefs
}: {
	history: History;
	message: Message;
	h: MessageHandlers;
	prefs: ChatPrefs;
}) {
	const user = useAuthStore((s) => s.user);
	const edit = h.editing?.(message);
	// Skills picked with `/` arrive as leading tags: shown as labels, never as markup.
	const { skills, text } = splitSkillTags(message.content);
	const body = (
		<>
			<SkillChips skills={skills} />
			{prefs.markdownInUserMessages ? (
				<Markdown id={`user-${message.id}`} content={text} />
			) : (
				<div className="whitespace-pre-wrap">{text}</div>
			)}
		</>
	);
	const actions = !edit && (
		<div className={ACTION_ROW}>
			<SiblingNav history={history} message={message} onBranch={h.onBranch} />
			{h.extraActions?.(message, { isLast: false })}
			<CopyButton text={text} />
		</div>
	);
	if (!prefs.chatBubble) {
		return (
			<div className="group flex w-full gap-3" data-testid="user-message" id={`message-${message.id}`}>
				<ProfileAvatar
					src={`${WEBUI_API_BASE_URL}/users/${user?.id}/profile/image`}
					name={user?.name}
					className="mt-1 size-7"
				/>
				<div className="min-w-0 flex-1">
					<div className="text-sm font-medium">{prefs.showUsername ? (user?.name ?? 'You') : 'You'}</div>
					{message.files?.length ? <Attachments files={message.files} documents={messageDocuments(message)} /> : null}
					{edit ?? (
						<div className="text-reading" dir="auto">
							{body}
						</div>
					)}
					{actions}
				</div>
			</div>
		);
	}
	return (
		<div className="group flex w-full flex-col items-end gap-1" data-testid="user-message" id={`message-${message.id}`}>
			{message.files?.length ? <Attachments files={message.files} documents={messageDocuments(message)} /> : null}
			{edit ?? <UserBubble>{body}</UserBubble>}
			{actions}
		</div>
	);
}

/** Ports Citations.svelte's list: "N Sources", expanding to one numbered button per source. */
function Sources({ message, onOpen }: { message: Message; onOpen: (n: number) => void }) {
	const [open, setOpen] = useState(false);
	const citations = citationsOf(message.sources);
	if (!citations.length) return null;
	return (
		<div className="my-1">
			<Button type="button" variant="ghost" size="xs" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
				{citations.length === 1 ? '1 Source' : `${citations.length} Sources`}
			</Button>
			{open && (
				<div className="mt-1 flex flex-wrap gap-1" aria-label="Sources">
					{citations.map((c, i) => (
						<Button
							key={c.id}
							type="button"
							variant="secondary"
							size="xs"
							className="max-w-60 truncate"
							onClick={() => onOpen(i + 1)}
						>
							<span className="text-muted-foreground mr-1">{i + 1}</span>
							{String(c.source?.name ?? c.id)}
						</Button>
					))}
				</div>
			)}
		</div>
	);
}

/**
 * Ports chat/Messages/ResponseMessage.svelte (the parts every reply needs):
 * model name and time, live status, the Markdown body, its sandbox outputs, an error, its sources,
 * suggested follow-ups, versions, Copy and Regenerate.
 */
export function ResponseMessage({
	history,
	message,
	h,
	isLast,
	chatId,
	compact = false,
	citationsEnabled = true,
	prefs = chatPrefs(null),
	versions,
	aside
}: {
	history: History;
	message: Message;
	h: MessageHandlers;
	isLast: boolean;
	chatId: string | null;
	compact?: boolean;
	citationsEnabled?: boolean;
	prefs?: ChatPrefs;
	/** The ids its pager moves between, when not every sibling (a side-by-side column's own versions). */
	versions?: string[];
	/** Shown at the end of the name line (a side-by-side column's "Selected" or "Continue with this answer"). */
	aside?: ReactNode;
}) {
	const userId = useAuthStore((s) => s.user?.id);
	// `modelName` is set only on replies streamed in this session; a loaded
	// chat has just the id, so look the name up as ResponseMessage.svelte does.
	const { models } = useModels();
	const modelName = models.find((m) => m.id === message.model)?.name ?? message.modelName ?? message.model;
	const sourceIds = sourceIdsOf(message.sources, citationsEnabled);
	const edit = h.editing?.(message);
	// What the reply gave the canvas: its fenced pages render in the text, its files as cards below.
	const documents = messageDocuments(message);
	const empty = !message.content && !message.error && !message.output?.length;
	// A reply that is nothing but an error: no text to copy, rate or read aloud (#992).
	const errorOnly = Boolean(message.error) && !message.content?.trim();
	// #1081 (S3-D4): a reply that was stopped, or reached the token limit, says so where it ends.
	const cut = message.done !== false && !errorOnly && !edit ? cutOffReason(message) : null;
	// DAT-5 (#1067): the time is always shown, relative, with the exact time in its title; it never reserves hidden space.
	const time = message.timestamp ? shownTime(message.timestamp) : null;
	return (
		<div className="group flex w-full gap-3" data-testid="response-message" id={`message-${message.id}`}>
			{!compact && (
				<ProfileAvatar src={modelImage(message.model ?? '')} name={modelName} className="mt-1 size-7 max-sm:hidden" />
			)}
			<div className="min-w-0 flex-1">
				{/* Wraps rather than squeezing: the time, then a column's Selected or Continue, go to the next line. */}
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<span className="text-body font-strong max-w-full min-w-0 truncate" title={modelName}>
						{modelName}
					</span>
					{time && (
						<time className="text-caption text-foreground-muted shrink-0" dateTime={time.iso} title={time.exact}>
							{time.label}
						</time>
					)}
					{aside && <div className="ms-auto shrink-0">{aside}</div>}
				</div>
				<StatusLine message={message} />
				{edit ??
					(empty && !message.done ? null : message.output?.length ? (
						// The reply as it happened: its texts and every step between them.
						<ReplySteps
							id={message.id}
							output={message.output}
							done={message.done !== false}
							plain={!prefs.markdownInAssistantMessages}
							formatText={citationsEnabled ? undefined : stripCitations}
							modelName={message.modelName}
							chatId={chatId ?? undefined}
							messageId={message.id}
							resolvable={Boolean(chatId) && message.role === 'assistant' && userId !== undefined}
							sourceIds={sourceIds}
							onSourceClick={(id) => h.onSourceClick?.(message, id)}
							onToolCallResolved={h.onToolCallResolved}
							documents={documents}
							onRun={
								message.role === 'assistant' && h.onRun && chatId
									? (code) => (h.onRun as CodeRunner)(code, chatId)
									: undefined
							}
						/>
					) : !prefs.markdownInAssistantMessages ? (
						<div className="text-reading whitespace-pre-wrap" dir="auto">
							{removeAllDetails(citationsEnabled ? message.content : stripCitations(message.content))}
						</div>
					) : (
						<Markdown
							id={message.id}
							content={citationsEnabled ? message.content : stripCitations(message.content)}
							done={message.done !== false}
							modelName={message.modelName}
							chatId={chatId ?? undefined}
							messageId={message.id}
							resolvable={Boolean(chatId) && message.role === 'assistant' && userId !== undefined}
							sourceIds={sourceIds}
							onSourceClick={(id) => h.onSourceClick?.(message, id)}
							onToolCallResolved={h.onToolCallResolved}
							documents={documents}
							onRun={
								message.role === 'assistant' && h.onRun && chatId
									? (code) => (h.onRun as CodeRunner)(code, chatId)
									: undefined
							}
						/>
					))}
				{/* The reply's spinner, below everything shown so far, while it is written. */}
				{!edit && message.done === false && !message.error && <ReplyOrb output={message.output} />}
				{!edit &&
					documents
						.filter((d) => d.source.type !== 'block')
						// Keyed by the first copy, so an edit updates the card in place and it keeps the focus.
						.map((d) => <DocumentCard key={d.earlier?.[0]?.id ?? d.id} document={d} />)}
				{message.error ? (
					<ErrorReply
						message={message}
						onRetry={h.onRetry && (() => h.onRetry?.(message))}
						onTryAnotherModel={h.onTryAnotherModel}
					/>
				) : null}
				{cut && (
					<div className="mt-2 flex flex-wrap items-center gap-2" data-testid="cut-off">
						<span className="text-dense text-foreground-muted flex items-center gap-1.5">
							<CircleStop className="size-3.5" aria-hidden />
							{cut === 'length' ? 'Reached the token limit' : 'Stopped'}
						</span>
						{isLast && h.onContinue && canContinue(message) && (
							<Button type="button" variant="outline" size="xs" onClick={() => h.onContinue?.(message)}>
								<PlayCircle aria-hidden />
								Continue
							</Button>
						)}
						{h.onRetry && (
							<Button
								type="button"
								variant="outline"
								size="xs"
								className="regenerate-response-button"
								onClick={() => h.onRetry?.(message)}
							>
								<RotateCcw aria-hidden />
								Regenerate
							</Button>
						)}
					</div>
				)}
				<Sources message={message} onOpen={(n) => h.onSourceClick?.(message, n)} />
				{message.done !== false && !edit && (
					<div className={ACTION_ROW}>
						<SiblingNav history={history} message={message} onBranch={h.onBranch} ids={versions} />
						{!errorOnly && <CopyButton text={removeAllDetails(message.content)} className="copy-response-button" />}
						{/* A failed reply's Retry, or a stopped reply's labelled Regenerate, stands in for this one. */}
						{errorOnly || (cut && h.onRetry) ? null : h.regenerate ? (
							h.regenerate(message)
						) : (
							<Tip content="Regenerate">
								<Button
									type="button"
									aria-label="Regenerate"
									variant="ghost"
									size="icon-sm"
									className="regenerate-response-button"
									onClick={() => h.onRegenerate(message)}
								>
									<RotateCcw className="size-3.5" />
								</Button>
							</Tip>
						)}
						{h.extraActions?.(message, { isLast, errorOnly, cutOff: Boolean(cut) })}
					</div>
				)}
				{h.below?.(message)}
				{(isLast || prefs.keepFollowUps) && message.done && message.followUps?.length ? (
					<div className="mt-3 flex flex-col items-start gap-2">
						<span className="text-caption text-foreground-muted" id={`follow-ups-${message.id}`}>
							Suggested follow-ups
						</span>
						<ul className="flex flex-wrap gap-2" aria-labelledby={`follow-ups-${message.id}`}>
							{message.followUps.map((f, i) => (
								<li key={i} className="max-w-full">
									{/* ACT-7/COL-7 (#1087): a follow-up is a button, so it looks like one; a long one wraps. */}
									<Button
										type="button"
										variant="outline"
										size="sm"
										className="h-auto min-h-7 max-w-full shrink py-1 text-start whitespace-normal"
										onClick={() => h.onFollowUp(f)}
									>
										<CornerDownRight aria-hidden />
										{f}
									</Button>
								</li>
							))}
						</ul>
					</div>
				) : null}
			</div>
		</div>
	);
}

/**
 * Ports MultiResponseMessages.svelte: one column per model, each with its own
 * versions and its own actions (#945, #991). The turn is wider than the reading
 * column, the columns stack when there is no room for them side by side, and
 * the column the chat continues from says "Selected"; each other one offers
 * "Continue with this answer".
 */
function MultiResponse({
	history,
	parentId,
	h,
	chatId,
	isLast,
	prefs
}: {
	history: History;
	parentId: string;
	h: MessageHandlers;
	chatId: string | null;
	isLast: boolean;
	prefs: ChatPrefs;
}) {
	const columns = replyColumns(history, parentId);
	const currentPath = new Set(messagesList(history, history.currentId).map((m) => m.id));
	return (
		<div className="@container w-full" data-testid="multi-response">
			<div className="flex flex-col gap-3 @2xl:flex-row">
				{columns.map((col) => {
					const id = col.messageIds[col.selected];
					const m = history.messages[id];
					const active = currentPath.has(id);
					return (
						<div
							key={col.modelIdx}
							className={cn(
								'rounded-panel min-w-0 flex-1 border p-3',
								active ? 'border-border-control' : 'border-border-divider'
							)}
							data-active={active || undefined}
						>
							<ResponseMessage
								history={history}
								message={m}
								h={h}
								chatId={chatId}
								isLast={isLast && active}
								compact
								citationsEnabled={h.citationsFor?.(m.model) ?? true}
								prefs={prefs}
								versions={col.messageIds}
								aside={
									active ? (
										<Badge variant="secondary">
											<Check data-icon="inline-start" aria-hidden />
											Selected
										</Badge>
									) : (
										<Button
											type="button"
											variant="outline"
											size="xs"
											onClick={() => h.onBranch(showBranch(history, id))}
										>
											Continue with this answer
										</Button>
									)
								}
							/>
						</div>
					);
				})}
			</div>
		</div>
	);
}

/** Ports chat/Messages.svelte: the current path through the conversation. */
export function ChatMessages({ history, h, chatId }: { history: History; h: MessageHandlers; chatId: string | null }) {
	const prefs = useChatPrefs();
	const path = messagesList(history, history.currentId);
	const rendered = new Set<string>();
	// Each turn sets its own width, so a side-by-side turn can be wider than the reading column (#991).
	const turn = cn('mx-auto w-full', prefs.widescreen ? 'max-w-none' : 'max-w-3xl');
	return (
		<div className="flex w-full flex-col gap-6 px-4 py-6" dir={prefs.direction} data-testid="chat-column">
			{path.map((m, i) => {
				const isLast = i === path.length - 1;
				if (m.role === 'user')
					return (
						<div key={m.id} className={turn}>
							<UserMessage history={history} message={m} h={h} prefs={prefs} />
						</div>
					);
				const parent = m.parentId ? history.messages[m.parentId] : null;
				if (parent && (parent.models?.length ?? 0) > 1) {
					if (rendered.has(parent.id)) return null;
					rendered.add(parent.id);
					return (
						<div key={`multi-${parent.id}`} className={cn('mx-auto w-full', !prefs.widescreen && 'max-w-6xl')}>
							<MultiResponse
								history={history}
								parentId={parent.id}
								h={h}
								chatId={chatId}
								isLast={isLast}
								prefs={prefs}
							/>
						</div>
					);
				}
				return (
					<div key={m.id} className={turn}>
						<ResponseMessage
							history={history}
							message={m}
							h={h}
							chatId={chatId}
							isLast={isLast}
							citationsEnabled={h.citationsFor?.(m.model) ?? true}
							prefs={prefs}
						/>
					</div>
				);
			})}
		</div>
	);
}
