// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitWithin, isHeic, photoToJpeg, scaleImage } from './image';

// jsdom decodes and draws nothing, so the picture's size and the canvas are
// stood in for here; e2e/chat-photos.spec.ts has the browser's own.
let picture: { width: number; height: number } | null;
let drawn: { width: number; height: number; type: string; quality?: number }[];
let context: { drawImage: ReturnType<typeof vi.fn> } | null;
let encoded: Blob | null | undefined;
const revoke = vi.fn();

beforeEach(() => {
	picture = { width: 4000, height: 3000 };
	drawn = [];
	context = { drawImage: vi.fn() };
	encoded = undefined;
	revoke.mockClear();
	vi.stubGlobal(
		'Image',
		class {
			width = picture?.width ?? 0;
			height = picture?.height ?? 0;
			onload = () => {};
			onerror = () => {};
			set src(_: string) {
				queueMicrotask(() => (picture ? this.onload() : this.onerror()));
			}
		}
	);
	vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:photo', revokeObjectURL: revoke }));
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context as never);
	vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
		this: HTMLCanvasElement,
		done,
		type = '',
		quality
	) {
		drawn.push({ width: this.width, height: this.height, type, quality });
		done(encoded === undefined ? new Blob(['drawn'], { type }) : encoded);
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const file = (name: string, type: string) => new File(['original'], name, { type });

describe('isHeic', () => {
	it('goes by the type, and by the name only when there is none', () => {
		expect(isHeic({ type: 'image/heic', name: 'a' })).toBe(true);
		expect(isHeic({ type: '', name: 'IMG_1.HEIF' })).toBe(true);
		expect(isHeic({ type: 'image/jpeg', name: 'IMG_1.heic' })).toBe(false);
		expect(isHeic({ type: '', name: 'heic.txt' })).toBe(false);
	});
});

describe('fitWithin', () => {
	it('keeps the shape, never enlarges, and never rounds a side to nothing', () => {
		expect(fitWithin({ width: 4000, height: 3000 }, { width: 2000, height: 2000 })).toEqual({
			width: 2000,
			height: 1500
		});
		expect(fitWithin({ width: 3000, height: 4000 }, { width: null, height: 1000 })).toEqual({
			width: 750,
			height: 1000
		});
		expect(fitWithin({ width: 100, height: 50 }, { width: 2000, height: null })).toEqual({ width: 100, height: 50 });
		expect(fitWithin({ width: 9000, height: 2 }, { width: 100, height: null })).toEqual({ width: 100, height: 1 });
	});
});

describe('scaleImage', () => {
	it.each([
		['a.jpg', 'image/jpeg', 'image/jpeg'],
		['a.png', 'image/png', 'image/png'],
		['a.webp', 'image/webp', 'image/png']
	])('scales %s (%s) down and saves it as %s', async (name, type, saved) => {
		const scaled = await scaleImage(file(name, type), { width: 1000, height: null });
		expect(drawn).toEqual([expect.objectContaining({ width: 1000, height: 750, type: saved })]);
		expect([scaled.name, scaled.type, await scaled.text()]).toEqual([name, saved, 'drawn']);
		expect(revoke).toHaveBeenCalledWith('blob:photo');
	});

	it('gives back the same file when it already fits', async () => {
		const original = file('a.jpg', 'image/jpeg');
		expect(await scaleImage(original, { width: 4000, height: 4000 })).toBe(original);
	});
});

describe('photoToJpeg', () => {
	it('makes a JPEG named .jpg, unscaled when nothing sets a size', async () => {
		const jpeg = await photoToJpeg(file('IMG_1.HEIC', ''), null);
		expect(drawn).toEqual([expect.objectContaining({ width: 4000, height: 3000, type: 'image/jpeg' })]);
		expect([jpeg.name, jpeg.type]).toEqual(['IMG_1.jpg', 'image/jpeg']);
		expect((await photoToJpeg(file('.heic', 'image/heic'), null)).name).toBe('photo.jpg');
	});

	it('stays within the largest canvas iOS draws, whatever size is set or left empty', async () => {
		picture = { width: 8064, height: 6048 };
		for (const box of [null, { width: 6000, height: 6000 }, { width: '' as never, height: 6000 }])
			await photoToJpeg(file('a.heic', 'image/heic'), box);
		expect(drawn.map((d) => [d.width, d.height])).toEqual(Array(3).fill([4096, 3072]));
	});

	it('rejects, and lets go of the file, when it cannot be read, drawn or saved', async () => {
		picture = null;
		await expect(photoToJpeg(file('a.heic', 'image/heic'), null)).rejects.toThrow('Could not read that image.');
		picture = { width: 10, height: 10 };
		context = null;
		await expect(photoToJpeg(file('a.heic', 'image/heic'), null)).rejects.toThrow('Could not convert that image.');
		context = { drawImage: vi.fn() };
		encoded = null;
		await expect(photoToJpeg(file('a.heic', 'image/heic'), null)).rejects.toThrow('Could not convert that image.');
		expect(revoke).toHaveBeenCalledTimes(3);
	});
});
