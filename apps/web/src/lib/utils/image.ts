/**
 * Scales a picked image so it covers a centred 250x250 square and returns it as
 * a webp data URL -- the profile-picture treatment the backend applies to user,
 * model and arena-model images alike. Rejects if the file cannot be read as an image.
 */
export function resizeToDataUrl(file: File, size = 250): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error);
		reader.onload = (event) => {
			const img = new Image();
			img.onerror = () => reject(new Error('Could not read that image.'));
			img.onload = () => {
				const canvas = document.createElement('canvas');
				canvas.width = size;
				canvas.height = size;
				const aspectRatio = img.width / img.height;
				const width = aspectRatio > 1 ? size * aspectRatio : size;
				const height = aspectRatio > 1 ? size : size / aspectRatio;
				canvas.getContext('2d')?.drawImage(img, (size - width) / 2, (size - height) / 2, width, height);
				resolve(canvas.toDataURL('image/webp', 0.8));
			};
			img.src = String(event.target?.result);
		};
		reader.readAsDataURL(file);
	});
}

export const ACCEPTED_IMAGE_TYPES = ['image/gif', 'image/webp', 'image/jpeg', 'image/png'];

/** An iPhone's own photo format. The name counts only when the browser gave no type (#220). */
export const isHeic = (file: Pick<File, 'type' | 'name'>) =>
	/^image\/hei[cf]$/i.test(file.type) || (!file.type && /\.hei[cf]$/i.test(file.name));

/** The longest side of a photo taken in the app, when no Image Compression size applies: page text stays readable. */
export const PHOTO_SIDE = 2048;
/** iOS draws nothing on a canvas of more than 4096 x 4096 pixels, and a 48-megapixel photo has more. */
const CANVAS_SIDE = 4096;

export type ImageBox = { width: number | null; height: number | null };

/** What an image of this size becomes to fit the box, keeping its shape. Never larger than it was. */
export function fitWithin(image: { width: number; height: number }, box: ImageBox) {
	const ratio = Math.min(box.width ? box.width / image.width : 1, box.height ? box.height / image.height : 1, 1);
	return {
		width: Math.max(1, Math.round(image.width * ratio)),
		height: Math.max(1, Math.round(image.height * ratio))
	};
}

async function draw(file: Blob, box: ImageBox, type: string): Promise<{ blob: Blob; scaled: boolean }> {
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		await new Promise((resolve, reject) => {
			img.onload = resolve;
			img.onerror = () => reject(new Error('Could not read that image.'));
			img.src = url;
		});
		const size = fitWithin(img, box);
		const canvas = document.createElement('canvas');
		canvas.width = size.width;
		canvas.height = size.height;
		const context = canvas.getContext('2d');
		if (!context) throw new Error('Could not convert that image.');
		context.drawImage(img, 0, 0, size.width, size.height);
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
		if (!blob) throw new Error('Could not convert that image.');
		return { blob, scaled: size.width < img.width || size.height < img.height };
	} finally {
		URL.revokeObjectURL(url);
	}
}

/** The image scaled down to fit the box, or the same file when it already does. A JPEG stays one; anything else becomes a PNG. */
export async function scaleImage(file: File, box: ImageBox): Promise<File> {
	const { blob, scaled } = await draw(file, box, file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png');
	return scaled ? new File([blob], file.name, { type: blob.type }) : file;
}

/** A photo as a JPEG that fits the box, named `.jpg`. Rejects when the browser cannot read it (HEIC, outside Safari). */
export async function photoToJpeg(file: File, box: ImageBox | null): Promise<File> {
	// An emptied Image Compression field is saved as '', which is no limit, like null.
	const side = (value: number | null | undefined) => Math.min(value || CANVAS_SIDE, CANVAS_SIDE);
	const { blob } = await draw(file, { width: side(box?.width), height: side(box?.height) }, 'image/jpeg');
	return new File([blob], `${file.name.replace(/\.[^.]*$/, '') || 'photo'}.jpg`, { type: 'image/jpeg' });
}
