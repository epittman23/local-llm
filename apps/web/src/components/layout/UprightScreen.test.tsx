import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UprightScreen } from './UprightScreen';

/** A device: its screen's two sides as they are now, whether it is touched, and how it is held. */
function device({
	width,
	height,
	touch = true,
	held
}: {
	width: number;
	height: number;
	touch?: boolean;
	held?: string;
}) {
	const orientation = held ? Object.assign(new EventTarget(), { type: held }) : undefined;
	vi.stubGlobal('screen', { width, height, orientation });
	vi.stubGlobal('navigator', { maxTouchPoints: touch ? 5 : 0 });
	vi.stubGlobal('matchMedia', () => ({ matches: touch }));
	return orientation;
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('UprightScreen', () => {
	it.each([
		['a phone turned sideways', { width: 844, height: 390, held: 'landscape-primary' }, true],
		[
			'an iPhone turned sideways, whose screen keeps its upright size',
			{ width: 390, height: 844, held: 'landscape-secondary' },
			true
		],
		['a phone held upright', { width: 390, height: 844, held: 'portrait-primary' }, false],
		['a tablet held sideways', { width: 1180, height: 820, held: 'landscape-primary' }, false],
		['the smallest tablet held sideways', { width: 1133, height: 744, held: 'landscape-primary' }, false],
		['a computer', { width: 800, height: 480, touch: false, held: 'landscape-primary' }, false],
		['a browser that does not say how it is held', { width: 844, height: 390 }, false]
	])('on %s', (_name, screenOf, shown) => {
		device(screenOf);
		render(<UprightScreen />);
		expect(screen.queryAllByRole('alert')).toHaveLength(shown ? 1 : 0);
	});

	it('comes when the phone is turned, goes when it is turned back, and keeps taps from the page', () => {
		const held = device({ width: 390, height: 844, held: 'portrait-primary' });
		const onPage = vi.fn();
		document.addEventListener('pointerdown', onPage);
		render(<UprightScreen />);
		const turn = (type: string) =>
			act(() => {
				Object.assign(held ?? {}, { type });
				held?.dispatchEvent(new Event('change'));
			});
		turn('landscape-primary');
		const cover = screen.getByRole('alert');
		expect(cover.textContent).toContain('Turn your phone upright');
		cover.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		expect(onPage).not.toHaveBeenCalled();
		turn('portrait-primary');
		expect(screen.queryByRole('alert')).toBeNull();
		document.removeEventListener('pointerdown', onPage);
	});
});
