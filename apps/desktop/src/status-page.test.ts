// static/status.js, the dialog's page script, run against just enough of a
// DOM: which view shows, what verbose boot folds away, and what it must not.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';

type Handler = (event: { preventDefault: () => void }) => void;

class El {
	hidden = false;
	open = false;
	checked = false;
	value = '';
	className = '';
	title = '';
	type = '';
	own = '';
	children: El[] = [];
	handlers: Record<string, Handler> = {};
	classList = { toggle: () => {} };
	scrollTop = 0;
	scrollHeight = 0;
	clientHeight = 0;
	focused = false;
	get textContent(): string {
		return this.own + this.children.map((c) => c.textContent).join(' ');
	}
	set textContent(text: string) {
		this.own = text;
		this.children = [];
	}
	append(...els: El[]) {
		this.children.push(...els);
	}
	replaceChildren(...els: El[]) {
		this.children = els;
	}
	setAttribute() {}
	focus() {
		this.focused = true;
	}
	addEventListener(name: string, f: Handler) {
		this.handlers[name] = f;
	}
}

const step = (label: string, state: string, more: object = {}) => ({ id: label, label, state, startedAt: 0, ...more });

function startupProgress(steps: object[], more: object = {}) {
	return { kind: 'startup', title: 'Starting local-llm', startedAt: 0, log: ['a line'], steps, ...more };
}

/** Loads the page as main.ts's window would, with `ready` as the answer to its first call. */
async function openPage(ready: { progress: object; view: string; verbose: boolean }) {
	const elements = new Map<string, El>();
	const $ = (id: string) => {
		const el = elements.get(id) ?? new El();
		elements.set(id, el);
		return el;
	};
	const document = { title: '', getElementById: $, createElement: () => new El() };
	const started: unknown[] = [];
	let tick = () => {};
	let update: (progress: object) => void = () => {};
	const window = {
		lllmStatus: {
			ready: async () => ready,
			onUpdate: (f: typeof update) => {
				update = f;
			},
			onView: () => {},
			action: async () => {},
			start: async (options: unknown) => void started.push(options)
		}
	};
	const setInterval = (f: () => void) => {
		tick = f;
	};
	runInNewContext(readFileSync(join(__dirname, '..', 'static', 'status.js'), 'utf8'), {
		window,
		document,
		setInterval
	});
	await new Promise((resolve) => setTimeout(resolve));
	return { $, document, started, tick: () => tick(), update: (progress: object) => update(progress) };
}

test('Start Options shows alone, keeps its title, and sends the choices', async () => {
	const page = await openPage({ progress: startupProgress([]), view: 'options', verbose: false });
	page.tick();
	expect(page.document.title).toBe('Start Options');
	expect([page.$('options-view').hidden, page.$('progress-view').hidden]).toEqual([false, true]);
	expect(page.$('options-start').focused).toBe(true);

	page.$('option-update').checked = true;
	page.$('option-verbose').checked = true;
	page.$('option-dont-ask').checked = true;
	page.$('options-form').handlers.submit?.({ preventDefault: () => {} });
	expect(page.started).toEqual([{ autoUpdate: true, verboseBoot: true, showStartOptions: false }]);
	expect(page.$('details').open).toBe(true);
});

const STEPS = [
	step('Check', 'done', { detail: 'The start options were not saved' }),
	step('Build the UI', 'done', { detail: 'vite v8', detailIsOutput: true }),
	step('Start the backend', 'running'),
	step('Open the app', 'pending')
];

test('verbose boot opens the log and folds the steps, but not a warning', async () => {
	const page = await openPage({ progress: startupProgress(STEPS), view: 'progress', verbose: true });
	expect(page.$('details').open).toBe(true);
	const steps = page.$('steps').textContent;
	expect(steps).toContain('1 step done');
	expect(steps).toContain('The start options were not saved');
	expect(steps).toContain('Start the backend');
	expect(steps).not.toContain('Build the UI');
	expect(steps).not.toContain('Open the app');
});

test('without verbose boot the log stays closed and every step shows', async () => {
	const page = await openPage({ progress: startupProgress(STEPS), view: 'progress', verbose: false });
	expect(page.$('details').open).toBe(false);
	const steps = page.$('steps').textContent;
	for (const { label } of STEPS) expect(steps).toContain(label);
	expect(steps).not.toContain('step done');
});

test('a failure shows the steps left, verbose or not', async () => {
	const page = await openPage({ progress: startupProgress(STEPS), view: 'progress', verbose: true });
	page.update(startupProgress(STEPS, { error: 'It stopped.' }));
	expect(page.$('steps').textContent).toContain('2 steps done');
	expect(page.$('steps').textContent).toContain('Open the app');
});
