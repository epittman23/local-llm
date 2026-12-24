import { useEffect } from 'react';

const holders = new Set<symbol>();

/**
 * Says that this page holds work a reload would lose, for as long as `unsaved`
 * is true: an editor's changes, a temporary chat. The browser asks about them
 * itself before a reload; the desktop app cannot, so what reloads the page
 * there (the update notice) asks `hasUnsavedWork` first.
 */
export function useUnsavedWork(unsaved: boolean) {
	useEffect(() => {
		if (!unsaved) return;
		const holder = Symbol('unsaved work');
		holders.add(holder);
		return () => {
			holders.delete(holder);
		};
	}, [unsaved]);
}

export const hasUnsavedWork = () => holders.size > 0;
