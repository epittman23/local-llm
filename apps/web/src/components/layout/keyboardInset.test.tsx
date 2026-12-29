import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keyboardInset, useKeyboardInset } from './keyboardInset';

describe('keyboardInset', () => {
	it('is what the keyboard covers', () => {
		expect(keyboardInset({ height: 508, scale: 1 }, 844)).toBe(336);
	});

	it('is 0 for a browser bar, and for a page zoomed by pinching', () => {
		expect(keyboardInset({ height: 790, scale: 1 }, 844)).toBe(0);
		expect(keyboardInset({ height: 422, scale: 2 }, 844)).toBe(0);
	});
});

describe('useKeyboardInset', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('follows the keyboard, puts the page back at the top, and cleans up', () => {
		const viewport = Object.assign(new EventTarget(), { height: 844, scale: 1 });
		vi.stubGlobal('visualViewport', viewport);
		vi.stubGlobal('innerHeight', 844);
		vi.stubGlobal('scrollY', 200);
		const scrollTo = vi.fn();
		vi.stubGlobal('scrollTo', scrollTo);
		const inset = () => document.documentElement.style.getPropertyValue('--keyboard-inset');

		const { unmount } = renderHook(() => useKeyboardInset());
		expect(inset()).toBe('0px');
		expect(scrollTo).not.toHaveBeenCalled();

		viewport.height = 508;
		act(() => void viewport.dispatchEvent(new Event('resize')));
		expect(inset()).toBe('336px');
		expect(scrollTo).toHaveBeenCalledWith(0, 0);

		viewport.height = 844;
		act(() => void viewport.dispatchEvent(new Event('resize')));
		expect(inset()).toBe('0px');

		unmount();
		expect(inset()).toBe('');
	});
});
