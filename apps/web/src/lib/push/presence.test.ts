import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { REPORT_MS, reportPresence } from './presence';

const show = (state: 'visible' | 'hidden') => {
	Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
	document.dispatchEvent(new Event('visibilitychange'));
};
const socket = { connected: true, emit: vi.fn(), on: vi.fn(), off: vi.fn() };
const start = () => reportPresence(socket as never);
const last = () => socket.emit.mock.calls.at(-1);

beforeEach(() => {
	vi.useFakeTimers();
	localStorage.clear();
	socket.connected = true;
	show('visible');
});
afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
	Reflect.deleteProperty(document, 'visibilityState');
});

it('reports the page, how long it has been idle and which device it is, while it is on screen', () => {
	localStorage.setItem('pushDevice', 'dev-1');
	const stop = start();
	vi.advanceTimersByTime(REPORT_MS * 2);
	expect(last()).toEqual(['page_state', { visible: true, idle: 10, device: 'dev-1' }]);
	window.dispatchEvent(new Event('keydown'));
	vi.advanceTimersByTime(REPORT_MS);
	expect(last()?.[1]).toMatchObject({ idle: 5 });
	stop();
});

it('says at once that it was hidden, and then nothing until it is back', () => {
	const stop = start();
	show('hidden');
	expect(last()?.[1]).toMatchObject({ visible: false });
	const sent = socket.emit.mock.calls.length;
	vi.advanceTimersByTime(60_000);
	expect(socket.emit).toHaveBeenCalledTimes(sent);
	show('visible');
	expect(last()?.[1]).toMatchObject({ visible: true, idle: 0 });
	stop();
});

it('sends nothing while disconnected or after it is stopped', () => {
	socket.connected = false;
	const stop = start();
	vi.advanceTimersByTime(REPORT_MS);
	expect(socket.emit).not.toHaveBeenCalled();
	socket.connected = true;
	stop();
	vi.advanceTimersByTime(REPORT_MS);
	show('hidden');
	expect(socket.emit).not.toHaveBeenCalled();
});
