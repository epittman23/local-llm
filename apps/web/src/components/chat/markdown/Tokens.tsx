import saveAs from 'file-saver';
import {
	ArrowRightCircle,
	Check,
	ChevronDown,
	ChevronUp,
	Copy,
	Download,
	Info,
	Lightbulb,
	Star,
	Zap
} from 'lucide-react';
import { createContext, Fragment, type ReactNode, useContext, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { OutsideMedia, useAllowed } from '@/components/common/OutsideMedia';
import { Button } from '@/components/ui/button';
import { CheckboxMark } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Table as DataTable, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { resolveChatMessageToolCall } from '@/lib/apis/chats';
import { codeBlocks } from '@/lib/chat/documents';
import { WEBUI_BASE_URL } from '@/lib/constants';
import { unescapeHtml } from '@/lib/markdown/content';
import { lexChat, type MdToken } from '@/lib/markdown/lexer';
import {
	type AlertType,
	alertOf,
	type DetailGroup,
	detailText,
	detailTitle,
	groupDetails,
	htmlKind,
	inAppPath,
	sourceLabel,
	tableToCsv,
	tableToTsv
} from '@/lib/markdown/markdownModel';
import { useAuthStore } from '@/lib/stores/authStore';
import { hostOf, outsideEmbed, outsideUrl } from '@/lib/ui/outsideMedia';
import { useCopy } from '@/lib/ui/useCopy';
import { cn } from '@/lib/utils';
import { CanvasContext } from '@/routes/chat/canvas/CanvasContext';
import { DocumentCard } from '@/routes/chat/canvas/DocumentCard';
import { CodeBlock } from './CodeBlock';
import { Katex } from './Katex';
import { useMarkdownEnv } from './MarkdownContext';
import { ToolCallDisplay } from './ToolCallDisplay';

// Ports chat/Messages/Markdown/MarkdownTokens.svelte and
// MarkdownInlineTokens.svelte: every token type the chat lexer produces,
// rendered as React elements. No token is turned into HTML by string: raw
// HTML in a response is either one of the recognised embeds (htmlKind) or
// shown as text, and the only innerHTML is KaTeX's, highlight.js's and
// mermaid's own output.

const ALERTS: Record<AlertType, { border: string; text: string; icon: typeof Info }> = {
	NOTE: { border: 'border-brand', text: 'text-brand', icon: Info },
	TIP: { border: 'border-success', text: 'text-success', icon: Lightbulb },
	IMPORTANT: { border: 'border-important', text: 'text-important', icon: Star },
	WARNING: { border: 'border-warning', text: 'text-warning', icon: ArrowRightCircle },
	CAUTION: { border: 'border-danger', text: 'text-danger', icon: Zap }
};

const iframeHeight = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
	try {
		const doc = e.currentTarget.contentWindow?.document;
		if (doc) e.currentTarget.style.height = `${doc.body.scrollHeight + 20}px`;
	} catch {
		/* cross-origin: keep the default height */
	}
};

const only = (url: string | null) => (url ? [url] : []);

/** Whether this is inside a link, where a Load button cannot go: `LinkToken` puts it after the link instead. */
const InLink = createContext(false);

/** An image; one on another site asks first (CNT-9). */
function Picture({ token }: { token: MdToken }) {
	const inLink = useContext(InLink);
	const urls = only(outsideUrl(token.href));
	const allowed = useAllowed(urls);
	if (inLink && !allowed) return <>{token.text || hostOf(urls[0])}</>;
	return (
		<OutsideMedia kind="image" urls={urls} label={token.text}>
			<img
				src={token.href}
				alt={token.text}
				className="my-1 max-h-96 rounded-lg"
				loading="lazy"
				referrerPolicy="no-referrer"
			/>
		</OutsideMedia>
	);
}

const imagesIn = (tokens: MdToken[]): MdToken[] =>
	tokens.flatMap((t) => (t.type === 'image' ? [t] : imagesIn(t.tokens ?? [])));

/** A link, with the box for each outside image it holds after it. */
function LinkToken({ token }: { token: MdToken }) {
	const link = useRef<HTMLSpanElement>(null);
	const urls = imagesIn(token.tokens ?? []).flatMap((t) => only(outsideUrl(t.href)));
	return (
		<>
			<span ref={link}>
				<InLink.Provider value={true}>
					<Link token={token}>{token.tokens ? <Inline tokens={token.tokens} /> : token.text}</Link>
				</InLink.Provider>
			</span>
			{[...new Set(urls)].map((url) => (
				<Fragment key={url}>
					{' '}
					<OutsideMedia kind="image" urls={[url]} onShown={() => link.current?.querySelector('a')?.focus()} />
				</Fragment>
			))}
		</>
	);
}

function HtmlToken({ text }: { text: string }) {
	const k = htmlKind(text);
	// A player, a frame or its Load button inside a link would follow the link when pressed.
	if (useContext(InLink) && k.kind !== 'br' && k.kind !== 'status') return <>{text}</>;
	switch (k.kind) {
		case 'video':
			return (
				<OutsideMedia kind="video" urls={only(outsideEmbed(k.src))}>
					<video src={k.src} controls className="my-2 max-w-full rounded-lg" />
				</OutsideMedia>
			);
		case 'audio':
			return (
				<OutsideMedia kind="audio" urls={only(outsideEmbed(k.src))}>
					<audio src={k.src} controls className="my-2" />
				</OutsideMedia>
			);
		case 'youtube':
			return (
				<OutsideMedia kind="video" urls={[`https://www.youtube.com/embed/${k.id}`]}>
					<iframe
						src={`https://www.youtube.com/embed/${k.id}`}
						title="YouTube video player"
						className="my-2 aspect-video w-full rounded-lg"
						allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
						referrerPolicy="strict-origin-when-cross-origin"
						allowFullScreen
					/>
				</OutsideMedia>
			);
		case 'iframe':
			return (
				<OutsideMedia kind="page" urls={only(outsideEmbed(k.src))}>
					<iframe
						src={k.src}
						title="Embedded content"
						sandbox=""
						referrerPolicy="no-referrer"
						className="my-2 w-full rounded-lg"
						onLoad={iframeHeight}
					/>
				</OutsideMedia>
			);
		case 'status':
			return (
				<div className={cn('text-muted-foreground my-1 line-clamp-1 text-sm', !k.done && 'animate-pulse')}>
					{k.title}
				</div>
			);
		case 'htmlFile':
			return (
				<iframe
					src={`${WEBUI_BASE_URL}/api/v1/files/${k.fileId}/content/html`}
					title="Content"
					sandbox="allow-scripts allow-downloads allow-forms"
					className="my-2 w-full rounded-lg"
					onLoad={iframeHeight}
				/>
			);
		case 'br':
			return <br />;
		default:
			return <>{k.text}</>;
	}
}

function SourceChip({ identifier, title }: { identifier: string | number; title: string | undefined }) {
	const env = useMarkdownEnv();
	if (!title) return null;
	return (
		<Button
			type="button"
			aria-label={`View source: ${sourceLabel(title)}`}
			variant="secondary"
			size="xs"
			className="mx-0.5 translate-y-[2px]"
			onClick={() => env.onSourceClick?.(identifier)}
		>
			<span className="line-clamp-1">{sourceLabel(title)}</span>
		</Button>
	);
}

function Citation({ token }: { token: MdToken }) {
	const env = useMarkdownEnv();
	const ids: number[] = token.ids ?? [];
	const identifiers: (string | number)[] = token.citationIdentifiers ?? ids;
	if (!env.sourceIds.length) return <>{token.raw}</>;
	if (ids.length === 1) return <SourceChip identifier={identifiers[0]} title={env.sourceIds[ids[0] - 1]} />;
	return (
		<Popover>
			<PopoverTrigger asChild>
				<Button type="button" variant="secondary" size="xs" className="mx-0.5 translate-y-[2px]">
					{sourceLabel(env.sourceIds[ids[0] - 1])} +{ids.length - 1}
				</Button>
			</PopoverTrigger>
			<PopoverContent className="flex w-auto max-w-sm flex-wrap gap-1 p-2">
				{identifiers.map((ident, i) => (
					<SourceChip
						key={i}
						identifier={ident}
						title={env.sourceIds[(typeof ident === 'string' ? parseInt(ident.split('#')[0]) : ident) - 1]}
					/>
				))}
			</PopoverContent>
		</Popover>
	);
}

function Link({ token, children }: { token: MdToken; children: ReactNode }) {
	const navigate = useNavigate();
	return (
		<a
			href={token.href}
			target="_blank"
			rel="nofollow noopener noreferrer"
			title={token.title ?? undefined}
			className="underline"
			onClick={(e) => {
				const path = inAppPath(token.href);
				if (path) {
					e.preventDefault();
					navigate(path);
				}
			}}
		>
			{children}
		</a>
	);
}

function Text({ token }: { token: MdToken }) {
	const env = useMarkdownEnv();
	const raw = unescapeHtml(token.raw ?? token.text ?? '');
	if (env.done || !env.fadeStreamingText) return <>{raw}</>;
	return <span className="animate-in fade-in duration-300">{raw}</span>;
}

export function Inline({ tokens }: { tokens: MdToken[] }) {
	return (
		<>
			{tokens.map((t, i) => {
				switch (t.type) {
					case 'escape':
						return <Fragment key={i}>{unescapeHtml(t.text)}</Fragment>;
					case 'html':
						return <HtmlToken key={i} text={t.text ?? t.raw} />;
					case 'link':
						return <LinkToken key={i} token={t} />;
					case 'image':
						return <Picture key={i} token={t} />;
					case 'strong':
						return (
							<strong key={i}>
								<Inline tokens={t.tokens ?? []} />
							</strong>
						);
					case 'em':
						return (
							<em key={i}>
								<Inline tokens={t.tokens ?? []} />
							</em>
						);
					case 'del':
						return (
							<del key={i}>
								<Inline tokens={t.tokens ?? []} />
							</del>
						);
					case 'underline':
						return (
							<u key={i}>
								<Inline tokens={t.tokens ?? []} />
							</u>
						);
					case 'codespan':
						return (
							<code key={i} className="bg-muted mx-0.5 rounded-md px-1 py-0.5 font-mono">
								{unescapeHtml(t.text)}
							</code>
						);
					case 'br':
						return <br key={i} />;
					case 'inlineKatex':
						return t.text ? <Katex key={i} content={t.text} displayMode={t.displayMode ?? false} inParagraph /> : null;
					case 'mention':
						return (
							<span key={i} className="text-brand bg-brand/10 rounded px-0.5" data-type="mention">
								{t.triggerChar}
								{t.label}
							</span>
						);
					case 'footnote':
						return (
							<sup key={i} className="text-muted-foreground">
								[{t.text}]
							</sup>
						);
					case 'citation':
						return <Citation key={i} token={t} />;
					case 'checkbox':
						return null;
					case 'text':
						return t.tokens ? <Inline key={i} tokens={t.tokens} /> : <Text key={i} token={t} />;
					default:
						return <Fragment key={i}>{t.raw}</Fragment>;
				}
			})}
		</>
	);
}

function Collapsible({
	title,
	attributes,
	defaultOpen,
	disabled,
	children
}: {
	title: string;
	attributes?: Record<string, string>;
	defaultOpen: boolean;
	disabled?: boolean;
	children?: ReactNode;
}) {
	const env = useMarkdownEnv();
	const [open, setOpen] = useState(defaultOpen);
	const pending =
		!(attributes?.done === 'true' || env.done) && ['reasoning', 'code_interpreter'].includes(attributes?.type ?? '');
	return (
		<div className="my-1 w-full" data-testid="details">
			<Button
				type="button"
				disabled={disabled}
				variant="ghost"
				size="sm"
				className={cn(pending && 'animate-pulse')}
				aria-expanded={open}
				onClick={() => setOpen((o) => !o)}
			>
				{detailTitle(attributes, title, env.done)}
				{!disabled && (open ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />)}
			</Button>
			{open && !disabled && <div className="border-muted text-muted-foreground mt-1 border-l-2 pl-3">{children}</div>}
		</div>
	);
}

// How many fenced blocks a token holds, with the walker the documents use (lib/chat/documents.ts), so a block's
// ordinal here is its ordinal there. Remembered per token: a streaming message re-renders every token each time.
const blockCounts = new WeakMap<object, number>();
function blocksIn(token: MdToken | MdToken[]): number {
	let count = blockCounts.get(token);
	if (count === undefined) {
		count = codeBlocks(Array.isArray(token) ? token : [token]).length;
		blockCounts.set(token, count);
	}
	return count;
}

/**
 * A fenced block: a card when the message's documents hold it as an html or svg page (a complete one, or a long
 * one), else a code block; a long block of other code stays a code block with an Open in canvas button. The
 * message's documents decide which, so what is a document is settled in one place (lib/chat/documents.ts).
 */
function FencedBlock({ id, token, ordinal }: { id: string; token: MdToken; ordinal: number }) {
	const env = useMarkdownEnv();
	const canvas = useContext(CanvasContext);
	const doc = env.messageId ? env.documents?.find((d) => d.id === `block:${env.messageId}:${ordinal}`) : undefined;
	if (doc?.kind === 'html') return <DocumentCard document={doc} />;
	return (
		<CodeBlock
			id={id}
			lang={token.lang ?? ''}
			code={token.text ?? ''}
			complete={/(```|~~~)\s*$/.test(token.raw)}
			defaultCollapsed={env.collapseCodeBlocks}
			onRun={env.onRun}
			onOpenInCanvas={doc && canvas ? () => canvas.open(doc.id) : undefined}
		/>
	);
}

function Details({ token, base }: { token: MdToken; base: number }) {
	const env = useMarkdownEnv();
	const token_ = useAuthStore((s) => s.token) ?? '';
	const [resolving, setResolving] = useState(false);
	const attributes: Record<string, string> = token.attributes ?? {};
	const text = detailText(token);
	if (attributes.type === 'tool_calls') {
		const resolve = async (approved: boolean) => {
			if (!env.chatId || !env.messageId || !attributes.id || resolving) return;
			setResolving(true);
			try {
				env.onToolCallResolved?.(
					await resolveChatMessageToolCall(
						token_,
						env.chatId,
						env.messageId,
						attributes.id,
						approved ? 'approve' : 'reject'
					)
				);
			} catch (e) {
				toast.error(String(e));
			}
			setResolving(false);
		};
		return (
			<ToolCallDisplay
				attributes={attributes}
				resultContent={text}
				messageDone={env.done}
				resolvable={env.resolvable}
				resolving={resolving}
				onResolve={resolve}
				defaultOpen={env.expandDetails}
			/>
		);
	}
	if (!text) return <Collapsible title={token.summary} attributes={attributes} defaultOpen={false} disabled />;
	return (
		<Collapsible title={token.summary} attributes={attributes} defaultOpen={env.expandDetails}>
			<Blocks tokens={lexChat(unescapeHtml(token.text))} base={base} />
		</Collapsible>
	);
}

function DetailGroupView({ group, base }: { group: DetailGroup; base: number }) {
	const env = useMarkdownEnv();
	const [open, setOpen] = useState(env.expandDetails);
	const running = !env.done;
	return (
		<div className="my-1" data-testid="details-group">
			<Button
				type="button"
				variant="ghost"
				size="sm"
				className={cn(running && 'animate-pulse')}
				aria-expanded={open}
				onClick={() => setOpen((o) => !o)}
			>
				{running ? 'Working...' : `${group.items.length} steps`}
				{open ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
			</Button>
			{open && (
				<div className="border-muted mt-1 border-l-2 pl-3">
					{group.items.map((t, i) => (
						<Details key={i} token={t} base={base + group.items.slice(0, i).reduce((n, d) => n + blocksIn(d), 0)} />
					))}
				</div>
			)}
		</div>
	);
}

/** A table's name for its scrolling region (DAT-6): its first few headings. */
function tableLabel(token: MdToken): string {
	const headings: string[] = token.header.map((h: MdToken) => unescapeHtml(h.text).trim()).filter(Boolean);
	return `Table: ${headings.slice(0, 3).join(', ')}${headings.length > 3 ? ', …' : ''}`;
}

/**
 * A Markdown table in the shared Table (DAT-1, DAT-6): cells never wrap, so a
 * wide table scrolls inside its frame with its hidden edge shaded, and its
 * Copy (tab-separated, so it pastes into a spreadsheet as cells) and Download
 * CSV sit above it, always visible, never over a heading (A11Y-4).
 */
function Table({ token, index }: { token: MdToken; index: number }) {
	const env = useMarkdownEnv();
	const { copied, copy } = useCopy();
	const align = (i: number) => (token.align[i] ? { textAlign: token.align[i] } : undefined);
	return (
		<div className="my-2 w-full" data-testid="markdown-table">
			<div className="flex justify-end gap-0.5">
				<Button type="button" variant="ghost" size="xs" onClick={() => void copy(tableToTsv(token), 'table')}>
					{copied ? <Check aria-hidden /> : <Copy aria-hidden />}
					{copied ? 'Copied' : 'Copy table'}
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					onClick={() =>
						saveAs(
							new Blob([`\uFEFF${tableToCsv(token)}`], { type: 'text/csv;charset=UTF-8' }),
							`table-${env.id}-${index}.csv`
						)
					}
				>
					<Download aria-hidden />
					Download CSV
				</Button>
			</div>
			<div className="overflow-hidden rounded-lg border">
				<DataTable aria-label={tableLabel(token)} className="text-body">
					<TableHeader className="bg-muted/50">
						<TableRow className="hover:bg-transparent">
							{token.header.map((h: MdToken, i: number) => (
								<TableHead key={i} scope="col" className="h-auto px-3 py-1.5" style={align(i)}>
									<Inline tokens={h.tokens} />
								</TableHead>
							))}
						</TableRow>
					</TableHeader>
					<TableBody>
						{token.rows.map((row: MdToken[], r: number) => (
							<TableRow key={r}>
								{row.map((cell, c) => (
									<TableCell key={c} className="px-3 py-1.5" style={align(c)}>
										<Inline tokens={cell.tokens} />
									</TableCell>
								))}
							</TableRow>
						))}
					</TableBody>
				</DataTable>
			</div>
		</div>
	);
}

/** A task item's box is a picture of its state (CheckboxMark), read out as "Done" or "Not done". */
function ListItems({ token, base }: { token: MdToken; base: number }) {
	let n = base;
	return (
		<>
			{token.items.map((item: MdToken, i: number) => {
				const at = n;
				n += blocksIn(item.tokens ?? []);
				return (
					<li key={i} className={item.task ? 'flex list-none gap-2' : undefined}>
						{item.task && (
							<>
								<CheckboxMark checked={Boolean(item.checked)} className={token.loose ? 'mt-3' : 'mt-1'} />
								<span className="sr-only">{item.checked ? 'Done: ' : 'Not done: '}</span>
							</>
						)}
						<div className="min-w-0">
							<Blocks tokens={item.tokens} top={token.loose} base={at} />
						</div>
					</li>
				);
			})}
		</>
	);
}

export function Blocks({
	tokens,
	top = true,
	paragraphSpan = false,
	base
}: {
	tokens: MdToken[];
	top?: boolean;
	paragraphSpan?: boolean;
	/** The ordinal of the first fenced block in `tokens`; the message's own base at the top level. */
	base?: number;
}) {
	const env = useMarkdownEnv();
	let n = base ?? env.blockBase ?? 0;
	return (
		<>
			{groupDetails(tokens).map((t, i) => {
				// This token's blocks are numbered from `at`, the next token's from after them.
				const at = n;
				n +=
					t.type === 'detail_group'
						? (t as DetailGroup).items.reduce((c, d) => c + blocksIn(d), 0)
						: blocksIn(t as MdToken);
				if (t.type === 'detail_group') return <DetailGroupView key={i} group={t as DetailGroup} base={at} />;
				const token = t as MdToken;
				switch (token.type) {
					case 'hr':
						return <hr key={i} className="my-4" />;
					case 'heading': {
						const H = `h${token.depth}` as 'h1';
						return (
							<H
								key={i}
								dir="auto"
								className={cn(
									'mt-4 mb-2 font-semibold',
									// TYP-2's steps: h1 heading, h2 title, h3 reading, the rest body.
									['text-heading', 'text-title', 'text-reading', 'text-body', 'text-body', 'text-body'][token.depth - 1]
								)}
							>
								<Inline tokens={token.tokens} />
							</H>
						);
					}
					case 'code':
						return token.raw.includes('```') || token.raw.includes('~~~') ? (
							<FencedBlock key={i} id={`${env.id}-${i}`} token={token} ordinal={at} />
						) : (
							<pre key={i} className="bg-muted overflow-x-auto rounded-lg p-3 text-sm">
								{token.text}
							</pre>
						);
					case 'table':
						return <Table key={i} token={token} index={i} />;
					case 'blockquote': {
						const alert = alertOf(token);
						if (alert) {
							const { border, text, icon: Icon } = ALERTS[alert.type];
							return (
								<div key={i} className={cn('my-2 border-l-4 pl-3', border)}>
									<div className={cn('flex items-center gap-1 text-sm font-medium', text)}>
										<Icon className="size-4" />
										{alert.type[0] + alert.type.slice(1).toLowerCase()}
									</div>
									<Blocks tokens={alert.tokens} base={at} />
								</div>
							);
						}
						return (
							<blockquote key={i} dir="auto" className="text-muted-foreground my-2 border-l-4 pl-3">
								<Blocks tokens={token.tokens} base={at} />
							</blockquote>
						);
					}
					case 'list':
						return token.ordered ? (
							<ol key={i} start={token.start || 1} dir="auto" className="my-2 list-decimal pl-6">
								<ListItems token={token} base={at} />
							</ol>
						) : (
							<ul key={i} dir="auto" className="my-2 list-disc pl-6">
								<ListItems token={token} base={at} />
							</ul>
						);
					case 'details':
						return <Details key={i} token={token} base={at} />;
					case 'html':
						return <HtmlToken key={i} text={token.text ?? token.raw} />;
					case 'paragraph':
						return paragraphSpan ? (
							<span key={i} dir="auto">
								<Inline tokens={token.tokens ?? []} />
							</span>
						) : (
							<p key={i} dir="auto" className="my-2 leading-relaxed">
								<Inline tokens={token.tokens ?? []} />
							</p>
						);
					case 'text':
						return top ? (
							<p key={i} dir="auto" className="my-1">
								{token.tokens ? <Inline tokens={token.tokens} /> : unescapeHtml(token.text)}
							</p>
						) : token.tokens ? (
							<Inline key={i} tokens={token.tokens} />
						) : (
							<Fragment key={i}>{unescapeHtml(token.text)}</Fragment>
						);
					case 'blockKatex':
					case 'inlineKatex':
						return token.text ? <Katex key={i} content={token.text} displayMode={token.displayMode ?? false} /> : null;
					case 'colonFence':
						return (
							<div key={i} className="bg-muted/30 my-2 rounded-xl border p-3" data-fence={token.fenceType}>
								<Blocks tokens={token.tokens ?? []} base={at} />
							</div>
						);
					case 'space':
					case 'checkbox':
						return null;
					default:
						return <Fragment key={i}>{token.raw}</Fragment>;
				}
			})}
		</>
	);
}
