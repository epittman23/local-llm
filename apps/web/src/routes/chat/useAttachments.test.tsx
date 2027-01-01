import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { uploadFile } from '@/lib/apis/files';
import { getUserSettings } from '@/lib/apis/users';
import type { Message } from '@/lib/chat/history';
import { pathFiles } from '@/lib/chat/request';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { photoToJpeg } from '@/lib/utils/image';
import { useAttachments } from './useAttachments';

// An upload that never answers, so the test sees the state while it is in flight.
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));
vi.mock('@/lib/apis/files', () => ({ uploadFile: vi.fn(() => new Promise(() => {})) }));
vi.mock('@/lib/apis/users', () => ({ getUserSettings: vi.fn(async () => ({ ui: {} })), updateUserSettings: vi.fn() }));
// jsdom draws no images: e2e/chat-photos.spec.ts has the real conversion.
vi.mock('@/lib/utils/image', async (original) => ({
	...(await original<typeof import('@/lib/utils/image')>()),
	photoToJpeg: vi.fn()
}));
// Each page is processed when the test answers it.
const pages: ((v: unknown) => void)[] = [];
vi.mock('@/lib/apis/retrieval', () => ({
	processUrl: vi.fn(() => new Promise((resolve) => pages.push(resolve)))
}));

const wrapper = ({ children }: { children: ReactNode }) => (
	<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);
const models = [{ id: 'm', name: 'M' }];
const blind = { id: 'text-only', name: 'Text only', info: { meta: { capabilities: { vision: false } } } };
const image = () => new File([new Uint8Array([137, 80, 78, 71])], 'photo.png', { type: 'image/png' });

describe('useAttachments', () => {
	beforeEach(() => {
		vi.mocked(toast.error).mockClear();
		vi.mocked(toast.warning).mockClear();
		vi.mocked(uploadFile).mockClear();
		vi.mocked(photoToJpeg).mockReset();
		useAuthStore.setState({
			status: 'authenticated',
			token: 't',
			user: { id: 'u1', email: '', name: 'U', role: 'admin', profile_image_url: '' }
		});
		useConfigStore.setState({ config: null });
	});

	it('lists an image as uploading at once, before it is read, so Send waits for it (docs/history/code-review.md L10)', () => {
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([image()]));
		expect(result.current.files).toEqual([expect.objectContaining({ name: 'photo.png', status: 'uploading' })]);
	});

	it("a temporary chat's image becomes a data URL", async () => {
		const { result } = renderHook(
			() => useAttachments({ temporary: true, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([image()]));
		expect(result.current.files).toEqual([expect.objectContaining({ type: 'image', status: 'uploading' })]);
		await waitFor(() =>
			expect(result.current.files[0]).toMatchObject({
				type: 'image',
				status: 'uploaded',
				url: expect.stringMatching(/^data:image\/png;base64,/)
			})
		);
	});

	it('pasted text asked for in full is attached with its whole content', () => {
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		act(() =>
			result.current.addFiles([new File(['long text'], 'Pasted_Text_1.txt', { type: 'text/plain' })], {
				context: 'full'
			})
		);
		expect(result.current.files).toEqual([
			expect.objectContaining({ name: 'Pasted_Text_1.txt', status: 'uploading', context: 'full' })
		]);
	});

	it("leaves a file's mode to the backend even when the account default is the entire document", async () => {
		vi.mocked(getUserSettings).mockResolvedValue({ ui: { defaultUploadContext: 'full' } } as never);
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		await waitFor(() => expect(getUserSettings).toHaveBeenCalled());
		await act(async () => {});
		act(() => result.current.addFiles([new File(['notes'], 'notes.txt', { type: 'text/plain' })]));
		expect(result.current.files).toEqual([expect.objectContaining({ name: 'notes.txt', status: 'uploading' })]);
		expect(result.current.files[0]).not.toHaveProperty('context');
		vi.mocked(getUserSettings).mockResolvedValue({ ui: {} } as never);
	});

	it('pages still waiting when the list is cleared do not come back into it (#217)', async () => {
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		let adding: Promise<void> | undefined;
		act(() => {
			adding = result.current.addWeb(['https://a.example/1', 'https://a.example/2']);
		});
		// Both are listed at once, so Send waits for both.
		expect(result.current.files.map((f) => f.name)).toEqual(['https://a.example/1', 'https://a.example/2']);

		act(() => result.current.clear());
		await act(async () => {
			pages[0]({ name: 'one', content: 'page one' });
			await waitFor(() => expect(pages).toHaveLength(2));
			pages[1]({ name: 'two', content: 'page two' });
			await adding;
		});
		expect(result.current.files).toEqual([]);
	});

	it('an image is refused when no selected model can see images, and the other files still go (#219)', () => {
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['text-only'], models: [blind] as never, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([image(), new File(['notes'], 'notes.txt', { type: 'text/plain' })]));
		expect(result.current.files).toEqual([expect.objectContaining({ name: 'notes.txt', status: 'uploading' })]);
		expect(toast.error).toHaveBeenCalledWith('None of your models can read images.');
	});

	it('an image is kept when at least one selected model can see images (#219)', () => {
		const { result } = renderHook(
			() =>
				useAttachments({
					temporary: false,
					selectedModels: ['text-only', 'm'],
					models: [blind, ...models] as never,
					chatId: null
				}),
			{ wrapper }
		);
		act(() => result.current.addFiles([image()]));
		expect(result.current.files).toEqual([expect.objectContaining({ name: 'photo.png', status: 'uploading' })]);
		expect(toast.warning).toHaveBeenCalledWith('Model(s) are not vision capable');
		expect(toast.error).not.toHaveBeenCalled();
	});

	it.each([
		['image/heic', 'photo.heic'],
		['image/heif', 'photo.heif'],
		['', 'IMG_0001.HEIC']
	])(
		'a HEIC image (%s %s) the browser cannot read is refused, not uploaded raw, and the other files still go (#220)',
		async (type, name) => {
			vi.mocked(photoToJpeg).mockRejectedValue(new Error('unreadable'));
			const { result } = renderHook(
				() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
				{ wrapper }
			);
			act(() =>
				result.current.addFiles([
					new File([new Uint8Array([0, 0, 0, 24])], name, { type }),
					new File(['notes'], 'notes.txt', { type: 'text/plain' })
				])
			);
			await waitFor(() =>
				expect(result.current.files).toEqual([expect.objectContaining({ name: 'notes.txt', status: 'uploading' })])
			);
			expect(toast.error).toHaveBeenCalledWith(
				'HEIC images are not supported. Convert the image to JPEG or PNG first.'
			);
			expect(toast.error).toHaveBeenCalledTimes(1);
			expect(vi.mocked(uploadFile).mock.calls.map(([, file]) => file.name)).toEqual(['notes.txt']);
		}
	);

	it.each([
		['image/heic', 'IMG_1.heic'],
		['', 'IMG_1.HEIC']
	])('a HEIC image (%s %s) the browser can read is uploaded as a JPEG, unscaled', async (type, name) => {
		const jpeg = new File(['jpeg'], 'IMG_1.jpg', { type: 'image/jpeg' });
		vi.mocked(photoToJpeg).mockResolvedValue(jpeg);
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([new File(['heic'], name, { type })]));
		await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1));
		expect(vi.mocked(uploadFile).mock.calls[0][1]).toBe(jpeg);
		expect(photoToJpeg).toHaveBeenCalledWith(expect.anything(), null);
		expect(result.current.files).toEqual([expect.objectContaining({ name: 'IMG_1.jpg', size: 4 })]);
	});

	it('a HEIC image is refused like any other image when no selected model can see images', () => {
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['text-only'], models: [blind] as never, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([new File(['heic'], 'IMG_1.HEIC', { type: '' })]));
		expect(result.current.files).toEqual([]);
		expect(toast.error).toHaveBeenCalledWith('None of your models can read images.');
	});

	it('a photo taken here is scaled to the default size with compression off, or to the size that is set', async () => {
		vi.mocked(photoToJpeg).mockResolvedValue(new File(['jpeg'], 'image.jpg', { type: 'image/jpeg' }));
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([image()], { photo: true }));
		await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1));
		expect(photoToJpeg).toHaveBeenLastCalledWith(expect.anything(), { width: 2048, height: 2048 });

		act(() => useConfigStore.setState({ config: { file: { image_compression: { width: 800 } } } as never }));
		act(() => result.current.addFiles([image()], { photo: true }));
		await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(2));
		expect(photoToJpeg).toHaveBeenLastCalledWith(expect.anything(), { width: 800, height: null });
	});

	it("a temporary chat's photo travels as the converted JPEG", async () => {
		vi.mocked(photoToJpeg).mockResolvedValue(new File(['jpeg'], 'IMG_1.jpg', { type: 'image/jpeg' }));
		const { result } = renderHook(
			() => useAttachments({ temporary: true, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([new File(['heic'], 'IMG_1.heic', { type: 'image/heic' })]));
		await waitFor(() =>
			expect(result.current.files).toEqual([
				expect.objectContaining({
					name: 'IMG_1.jpg',
					url: `data:image/jpeg;base64,${btoa('jpeg')}`,
					status: 'uploaded'
				})
			])
		);
		expect(uploadFile).not.toHaveBeenCalled();
	});

	it('a photo removed while it converts is not uploaded', async () => {
		let converted: (file: File) => void = () => {};
		vi.mocked(photoToJpeg).mockReturnValue(new Promise((resolve) => (converted = resolve)));
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([image()], { photo: true }));
		act(() => result.current.clear());
		await act(async () => converted(new File(['jpeg'], 'image.jpg', { type: 'image/jpeg' })));
		expect(uploadFile).not.toHaveBeenCalled();
		expect(result.current.files).toEqual([]);
	});

	it('the size limit counts what a photo became, not what the camera made', async () => {
		useConfigStore.setState({ config: { file: { max_size: 1 } } as never });
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		const large = (name: string) => new File([new Uint8Array(1024 * 1024 + 1)], name, { type: 'image/jpeg' });
		vi.mocked(photoToJpeg).mockResolvedValueOnce(new File(['small'], 'image.jpg', { type: 'image/jpeg' }));
		act(() => result.current.addFiles([large('image.jpg')], { photo: true }));
		await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1));
		expect(toast.error).not.toHaveBeenCalled();

		vi.mocked(photoToJpeg).mockResolvedValueOnce(large('still-large.jpg'));
		act(() => result.current.addFiles([large('still-large.jpg')], { photo: true }));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith('File size should not exceed 1 MB.'));
		await waitFor(() => expect(result.current.files.map((f) => f.name)).toEqual(['image.jpg']));
		expect(uploadFile).toHaveBeenCalledTimes(1);
	});

	it('a JPEG whose name ends in .heic is still attached (#220)', () => {
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: null }),
			{ wrapper }
		);
		act(() => result.current.addFiles([new File([new Uint8Array([255, 216])], 'photo.heic', { type: 'image/jpeg' })]));
		expect(result.current.files).toEqual([expect.objectContaining({ name: 'photo.heic', status: 'uploading' })]);
	});

	it('a saved version of a document is attached whole by reference, once, and goes to the model with the message (C16)', () => {
		const { result } = renderHook(
			() => useAttachments({ temporary: false, selectedModels: ['m'], models, chatId: 'c1' }),
			{ wrapper }
		);
		const version = {
			type: 'file',
			id: 'v2',
			name: 'fit.py',
			url: 'v2',
			size: 6,
			content_type: 'text/plain',
			collection_name: '',
			context: 'full'
		};
		act(() => result.current.addItem(version));
		act(() => result.current.addItem(version));
		expect(result.current.files).toEqual([expect.objectContaining({ ...version, status: 'processed' })]);
		// A sent message keeps the file as it is, and the request carries it with its full context.
		const sent: Message = {
			id: 'u1',
			parentId: null,
			childrenIds: [],
			role: 'user',
			content: 'Read it',
			done: true,
			files: result.current.files
		};
		expect(pathFiles([sent])).toEqual([expect.objectContaining({ id: 'v2', context: 'full' })]);
	});
});
