// The app window's preload: the one seam between the server's pages and
// this machine. It exposes `window.lllmDesktop` so the frontend can tell it
// is running in the desktop app, and lets it show and apply an update
// (updates.ts). The page can say yes or no to the update it was offered and
// nothing else: no path, command or commit crosses here. main.ts's handlers
// refuse any sender but the configured server's own page, over HTTPS or
// loopback (policy.ts's isAppPage), and anything added here later (local
// coding-agent tools) must too: otherwise any page shown in this window could
// run things on this machine (docs/guides/desktop.md).
//
// Sandboxed, so it is CommonJS and imports nothing but electron.

import { contextBridge, ipcRenderer } from 'electron';

// app.getVersion() is main-process only; main.ts passes it as an argument.
const versionArg = process.argv.find((arg) => arg.startsWith('--lllm-desktop-version='));

contextBridge.exposeInMainWorld(
	'lllmDesktop',
	Object.freeze({
		platform: process.platform,
		version: versionArg ? versionArg.slice('--lllm-desktop-version='.length) : '',
		updates: Object.freeze({
			get: () => ipcRenderer.invoke('updates:get'),
			/** Calls back with every new state; gives a function that stops it. */
			onChange: (callback: (state: unknown) => void) => {
				const listener = (_event: unknown, state: unknown) => callback(state);
				ipcRenderer.on('updates:state', listener);
				return () => {
					ipcRenderer.off('updates:state', listener);
				};
			},
			apply: (offer: number) => ipcRenderer.invoke('updates:apply', offer),
			dismiss: (offer: number) => ipcRenderer.invoke('updates:dismiss', offer),
			openLog: () => ipcRenderer.invoke('updates:open-log')
		})
	})
);
