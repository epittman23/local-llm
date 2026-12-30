// The context meter (docs/plans/chat-visibility.md, Phase 2): how full the
// model's context window is for the current agent's latest request, from the
// `chat:context` events a reply sends before and after each request and the
// reading stored on the message (`context`, beside `usage`).

import type { History, Message } from './history';

export type ContextPart = 'system' | 'tools' | 'messages' | 'steps' | 'summary';
export type ContextReading = {
	/** Tokens in the latest request: measured by the provider when `measured`, else estimated. */
	used: number;
	estimated?: number;
	measured?: boolean;
	/** The served window, else the model entry's Context window; null when neither is known. */
	window: number | null;
	/** Where compaction starts; null when it is off. */
	threshold: number | null;
	breakdown: Partial<Record<ContextPart, number>>;
};

/** The parts in the order the bar draws them, with the words the popover uses. */
export const CONTEXT_PARTS: { key: ContextPart; label: string }[] = [
	{ key: 'system', label: 'System prompt' },
	{ key: 'tools', label: 'Tool definitions' },
	{ key: 'messages', label: 'Earlier messages' },
	{ key: 'steps', label: "This reply's steps" },
	{ key: 'summary', label: 'Summary of earlier steps' }
];

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
const positive = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null);

/** A reading from an event or a stored message; null when it has no size. */
export function parseContextReading(raw: unknown): ContextReading | null {
	if (!raw || typeof raw !== 'object') return null;
	const r = raw as Record<string, unknown>;
	const used = count(r.used);
	if (!used) return null;
	const b = (r.breakdown && typeof r.breakdown === 'object' ? r.breakdown : {}) as Record<string, unknown>;
	const breakdown: ContextReading['breakdown'] = {};
	for (const { key } of CONTEXT_PARTS) if (count(b[key])) breakdown[key] = count(b[key]);
	return {
		used,
		estimated: count(r.estimated) || undefined,
		measured: r.measured === true,
		window: positive(r.window),
		threshold: positive(r.threshold),
		breakdown
	};
}

/** The reading of the reply shown last in the current branch: the latest one this agent made. */
export function latestContext(history: History): ContextReading | null {
	let id = history.currentId;
	while (id) {
		const m: Message | undefined = history.messages[id];
		if (!m) break;
		if (m.role === 'assistant') {
			const reading = parseContextReading(m.context);
			if (reading) return reading;
		}
		id = m.parentId ?? null;
	}
	return null;
}

/** Used as a share of the window, 0 to 1 (more than 1 when a request ran past it); null without a window. */
export const contextShare = (r: ContextReading) => (r.window ? r.used / r.window : null);

/**
 * "43", or "4.3" under 10, where a whole number would sit still for a long
 * time in a large window. Rounded down, so a full window is never shown before
 * it is; the epsilon keeps 2.9% from becoming 2.8 in binary.
 */
export function percentNumber(share: number): string {
	const tenths = Math.floor(share * 1000 + 1e-9);
	if (tenths >= 100) return `${Math.min(999, Math.floor(tenths / 10))}`;
	return (tenths / 10).toFixed(1);
}
export const percentText = (share: number) => `${percentNumber(share)}%`;

/** "12,345 tokens", "1.2k" is not used: the figures are read beside the window's. */
export const tokensText = (n: number) => `${n.toLocaleString('en-US')} token${n === 1 ? '' : 's'}`;

/** "8.9k" or "128k": the tokens used, short enough for the phone's circle; the whole number is in Activity. */
export const shortCount = (n: number) =>
	n < 1000
		? `${n}`
		: n < 9950
			? `${(n / 1000).toFixed(1)}k`
			: n < 999_500
				? `${Math.round(n / 1000)}k`
				: `${(n / 1e6).toFixed(1)}M`;

export type ContextLevel = 'ok' | 'near' | 'full';

/**
 * How full it reads (COL-3): `near` (warning) once the request reaches the
 * compaction threshold, or 90% of the window when compaction is off, since
 * earlier steps are about to be summarized or the window is close; `full`
 * (danger) once it reaches the window, where the request fails or is cut.
 */
export function contextLevel(r: ContextReading): ContextLevel {
	if (!r.window) return 'ok';
	if (r.used >= r.window) return 'full';
	if (r.used >= (r.threshold ?? r.window * 0.9)) return 'near';
	return 'ok';
}

/** The level as words: a status is never shown by colour alone (COL-3). */
export function levelText(r: ContextReading): string | null {
	const level = contextLevel(r);
	if (level === 'full') return 'The window is full';
	if (level === 'near') return r.threshold ? 'Past where earlier steps are summarized' : 'Nearly full';
	return null;
}

/** Each part's share of the bar (of the window when known, else of the request), in drawing order. */
export function breakdownShares(
	r: ContextReading
): { key: ContextPart; label: string; tokens: number; share: number }[] {
	const total = r.window ?? Math.max(1, sumParts(r));
	return CONTEXT_PARTS.filter(({ key }) => (r.breakdown[key] ?? 0) > 0).map(({ key, label }) => ({
		key,
		label,
		tokens: r.breakdown[key] ?? 0,
		share: Math.min(1, (r.breakdown[key] ?? 0) / total)
	}));
}

const sumParts = (r: ContextReading) => CONTEXT_PARTS.reduce((n, { key }) => n + (r.breakdown[key] ?? 0), 0);
