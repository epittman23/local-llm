import type { Page } from '@playwright/test';
import { json, mockChat } from './chat-helpers';
import { expect, test } from './test';

// Photos on a touch screen, with the browser's own image decoding. Chromium
// cannot read HEIC; that Safari can is checked on an iPhone (docs/plans/mobile-app.md).
test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 693 } });

/** A picture of this size: left half red, right half blue. */
async function picture(page: Page, width: number, height: number, type: string) {
	const data = await page.evaluate(
		([w, h, t]) => {
			const canvas = document.createElement('canvas');
			canvas.width = w as number;
			canvas.height = h as number;
			const context = canvas.getContext('2d') as CanvasRenderingContext2D;
			context.fillStyle = 'red';
			context.fillRect(0, 0, canvas.width / 2, canvas.height);
			context.fillStyle = 'blue';
			context.fillRect(canvas.width / 2, 0, canvas.width / 2, canvas.height);
			return canvas.toDataURL(t as string).split(',')[1];
		},
		[width, height, type] as const
	);
	return Buffer.from(data, 'base64');
}

/** The files uploaded so far: name, type, size in pixels, and the colour at the middle of each half. */
async function mockUploads(page: Page) {
	const uploads: { name: string; type: string; width: number; height: number; left: number[]; right: number[] }[] = [];
	await page.route(/\/api\/v1\/files\/(\?|$)/, async (route) => {
		const body = route.request().postDataBuffer() as Buffer;
		const start = body.indexOf('\r\n\r\n') + 4;
		const head = body.subarray(0, start).toString();
		const type = /Content-Type: (\S+)/i.exec(head)?.[1] ?? '';
		const end = body.indexOf(`\r\n${head.split('\r\n')[0]}`, start);
		const data = `data:${type};base64,${body.subarray(start, end).toString('base64')}`;
		const seen = await page.evaluate(async (src) => {
			const img = new Image();
			img.src = src;
			await img.decode();
			const canvas = document.createElement('canvas');
			canvas.width = img.width;
			canvas.height = img.height;
			const context = canvas.getContext('2d') as CanvasRenderingContext2D;
			context.drawImage(img, 0, 0);
			const at = (x: number) => [...context.getImageData(img.width * x, img.height / 2, 1, 1).data.slice(0, 3)];
			return { width: img.width, height: img.height, left: at(0.25), right: at(0.75) };
		}, data);
		uploads.push({ name: /filename="([^"]*)"/.exec(head)?.[1] ?? '', type, ...seen });
		return json(route, { id: `file${uploads.length}`, filename: 'x', meta: { content_type: type } });
	});
	return uploads;
}

test('a photo taken in the app is attached as a smaller JPEG', async ({ page }) => {
	const chat = await mockChat(page);
	const uploads = await mockUploads(page);
	await page.goto('/');
	await chat.socket.connected;

	const buffer = await picture(page, 4032, 3024, 'image/jpeg');
	await page.getByRole('button', { name: /^Add to message/ }).tap();
	const chooser = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Camera' }).tap();
	await (await chooser).setFiles({ name: 'image.jpeg', mimeType: 'image/jpeg', buffer });

	await expect(page.getByTestId('input-file')).toHaveCount(1);
	await expect.poll(() => uploads.length).toBe(1);
	expect(uploads[0]).toMatchObject({ name: 'image.jpg', type: 'image/jpeg', width: 2048, height: 1536 });
	expect(uploads[0].left[0]).toBeGreaterThan(240);
	expect(uploads[0].right[2]).toBeGreaterThan(240);
});

// Chromium goes by the bytes, not the label, so a JPEG labelled HEIC stands in for one it can read.
test('a readable HEIC is attached as a JPEG, kept within what iOS can draw', async ({ page }) => {
	const chat = await mockChat(page);
	const uploads = await mockUploads(page);
	await page.goto('/');
	await chat.socket.connected;

	const buffer = await picture(page, 5000, 3000, 'image/jpeg');
	await page.getByLabel('Upload files').setInputFiles({ name: 'IMG_1.HEIC', mimeType: 'image/heic', buffer });
	await expect.poll(() => uploads.length).toBe(1);
	expect(uploads[0]).toMatchObject({ name: 'IMG_1.jpg', type: 'image/jpeg', width: 4096, height: 2458 });
});

test('a picture from Upload files goes as it is, and unreadable HEIC is refused', async ({ page }) => {
	const chat = await mockChat(page);
	const uploads = await mockUploads(page);
	await page.goto('/');
	await chat.socket.connected;

	await page.getByLabel('Upload files').setInputFiles([
		{ name: 'large.png', mimeType: 'image/png', buffer: await picture(page, 3000, 1000, 'image/png') },
		{ name: 'IMG_1.HEIC', mimeType: 'image/heic', buffer: Buffer.from('not readable here') }
	]);
	await expect(page.getByText('HEIC images are not supported.')).toBeVisible();
	await expect(page.getByTestId('input-file')).toHaveCount(1);
	await expect.poll(() => uploads.length).toBe(1);
	expect(uploads[0]).toMatchObject({ name: 'large.png', type: 'image/png', width: 3000, height: 1000 });
});

test('a size set for images scales a JPEG as a JPEG and a PNG as a PNG', async ({ page }) => {
	const chat = await mockChat(page);
	await page.route('**/api/v1/users/user/settings', (route) =>
		json(route, {
			ui: { models: ['qwen'], imageCompression: true, imageCompressionSize: { width: 600, height: null } }
		})
	);
	const uploads = await mockUploads(page);
	await page.goto('/');
	await chat.socket.connected;

	for (const type of ['image/jpeg', 'image/png']) {
		await page
			.getByLabel('Upload files')
			.setInputFiles({ name: `a.${type.slice(6)}`, mimeType: type, buffer: await picture(page, 1200, 800, type) });
		await expect.poll(() => uploads.at(-1)?.type).toBe(type);
		expect(uploads.at(-1)).toMatchObject({ width: 600, height: 400 });
	}
});
