import { useEffect } from 'react';

type Work = { what: string; needsServer: boolean };

const held = new Map<symbol, Work>();

/**
 * Says that this page holds work a reload would lose, for as long as `active`
 * is true: an editor's changes, a temporary chat, a reply only this page
 * receives. The browser asks about it itself before a reload; the desktop app
 * cannot, so its update notice looks here first. `needsServer` is for work that
 * a new backend process ends too.
 */
export function useUnsavedWork(active: boolean, what = 'Unsaved changes on this page', needsServer = false) {
	useEffect(() => {
		if (!active) return;
		const key = Symbol(what);
		held.set(key, { what, needsServer });
		return () => {
			held.delete(key);
		};
	}, [active, what, needsServer]);
}

/** What a reload of this page would lose now, or with `needsServer` only what a new backend process ends, each named once. */
export function unsavedWork(needsServer = false): string[] {
	return [...new Set([...held.values()].filter((work) => !needsServer || work.needsServer).map((work) => work.what))];
}
