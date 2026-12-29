import { afterEach, describe, expect, it, vi } from 'vitest';
import { homeScreenSteps } from './homeScreen';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36';

function device(userAgent: string, { touch = 0, installed = false } = {}) {
	vi.stubGlobal('navigator', { userAgent, maxTouchPoints: touch });
	vi.stubGlobal('matchMedia', (query: string) => ({ matches: installed && query.includes('standalone') }));
}

describe('homeScreenSteps', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('names Safari on an iPhone, and on an iPad that says it is a Mac', () => {
		device(IPHONE, { touch: 5 });
		expect(homeScreenSteps()).toMatch(/Safari.*Add to Home Screen/);
		device(MAC, { touch: 5 });
		expect(homeScreenSteps()).toMatch(/Safari/);
	});

	it('names the browser menu on Android', () => {
		device(ANDROID, { touch: 5 });
		expect(homeScreenSteps()).toMatch(/menu/);
	});

	it('says nothing on a computer, or once installed', () => {
		device(LINUX);
		expect(homeScreenSteps()).toBeNull();
		device(MAC);
		expect(homeScreenSteps()).toBeNull();
		device(IPHONE, { touch: 5, installed: true });
		expect(homeScreenSteps()).toBeNull();
	});
});
