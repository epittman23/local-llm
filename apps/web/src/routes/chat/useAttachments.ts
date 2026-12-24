import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { uploadFile } from '@/lib/apis/files';
import { processUrl } from '@/lib/apis/retrieval';
import { allCapable, anyCapable, canUploadFiles, canUploadWeb, imageTargetSize } from '@/lib/chat/attachments';
import type { ChatFile } from '@/lib/chat/history';
import { useUserSettings } from '@/lib/settings/userSettings';
import { useAuthStore } from '@/lib/stores/authStore';
import { useConfigStore } from '@/lib/stores/configStore';
import { useUnsavedWork } from '@/lib/ui/unsavedWork';
import { uuid } from '@/lib/utils/uuid';
import type { ChatModel } from './useModels';

const readAsDataUrl = (file: Blob) =>
	new Promise<string>((resolve, reject) => {
		const r = new FileReader();
		r.onload = () => resolve(String(r.result));
		r.onerror = () => reject(r.error);
		r.readAsDataURL(file);
	});

/** Scales an image (a data URL) to fit within width x height, keeping its shape. */
async function scaleImage(dataUrl: string, width: number | null, height: number | null): Promise<string> {
	const img = new Image();
	await new Promise((resolve, reject) => {
		img.onload = resolve;
		img.onerror = reject;
		img.src = dataUrl;
	});
	const ratio = Math.min(width ? width / img.width : 1, height ? height / img.height : 1, 1);
	if (ratio >= 1) return dataUrl;
	const canvas = document.createElement('canvas');
	canvas.width = Math.round(img.width * ratio);
	canvas.height = Math.round(img.height * ratio);
	canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
	return canvas.toDataURL('image/png');
}

const TEXT_TYPES = /^(text\/|application\/(json|xml|javascript|x-sh|x-yaml|yaml|csv))/;

/**
 * The most files a chat may hold at once, or null for no limit. 0 or unset
 * is no limit, as Max Upload Size's is and as the field says (#596).
 */
export function uploadCountLimit(config: { file?: { max_count?: number | null } } | null | undefined): number | null {
	const max = config?.file?.max_count;
	return max ? max : null;
}

/**
 * The files attached to the next message (MessageInput.svelte's upload
 * handlers). Uploads go to the server (documents are processed for
 * retrieval, images kept as they are, after the optional scaling); a
 * temporary chat keeps nothing on the server, so its images travel as data
 * URLs and text files as their text. Web pages are fetched and processed by
 * the server; knowledge, notes and chats are added by reference.
 */
export function useAttachments({
	temporary,
	selectedModels,
	models,
	chatId
}: {
	temporary: boolean;
	selectedModels: string[];
	models: ChatModel[];
	chatId: string | null;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const user = useAuthStore((s) => s.user);
	const config = useConfigStore((s) => s.config) as {
		file?: {
			max_size?: number | null;
			max_count?: number | null;
			image_compression?: { width?: number | null; height?: number | null };
		};
	} | null;
	const { settings } = useUserSettings();
	const [files, setFilesState] = useState<ChatFile[]>([]);
	const ref = useRef(files);
	const setFiles = useCallback((next: ChatFile[] | ((f: ChatFile[]) => ChatFile[])) => {
		ref.current = typeof next === 'function' ? next(ref.current) : next;
		setFilesState(ref.current);
	}, []);
	const patch = (itemId: string, p: Partial<ChatFile>) =>
		setFiles((fs) => fs.map((f) => (f.itemId === itemId ? { ...f, ...p } : f)));
	const drop = (itemId: string) => setFiles((fs) => fs.filter((f) => f.itemId !== itemId));

	const uploadOne = useCallback(
		async (original: File, opts: { context?: 'full' } = {}) => {
			let file = original;
			const maxSize = config?.file?.max_size ?? null;
			// 0 or unset is no limit, as on the server (#238).
			if (maxSize && file.size > maxSize * 1024 * 1024) {
				toast.error(`File size should not exceed ${maxSize} MB.`);
				return;
			}
			if (file.size === 0) {
				toast.error('You cannot upload an empty file.');
				return;
			}
			// HEIC/HEIF: most browsers cannot decode it, so it cannot be shown or
			// scaled, and uploaded raw it fails at the provider. The Svelte app
			// converted it to JPEG with a dependency this port does not carry, so it
			// is refused (#220). The name counts only when the browser gave no type.
			if (/^image\/hei[cf]$/i.test(file.type) || (!file.type && /\.hei[cf]$/i.test(file.name))) {
				toast.error('HEIC images are not supported. Convert the image to JPEG or PNG first.');
				return;
			}
			const itemId = uuid();
			const image = file.type.startsWith('image/');
			if (!image && temporary) {
				if (!TEXT_TYPES.test(file.type) && !/\.(md|txt|csv|json|py|js|ts|html|css|ya?ml|xml|log)$/i.test(file.name)) {
					toast.error('Failed to extract content from the file.');
					return;
				}
				setFiles((fs) => [
					...fs,
					{
						itemId,
						id: uuid(),
						type: 'text',
						name: file.name,
						size: file.size,
						content: '',
						status: 'uploading'
					}
				]);
				const content = await file.text().catch(() => null);
				if (content === null) {
					toast.error('Failed to extract content from the file.');
					drop(itemId);
				} else patch(itemId, { content, status: 'uploaded' });
				return;
			}
			// Listed at once, as uploading, before an image is read or scaled: Send
			// waits for it, so a quick Enter can't leave it for the next message
			// (docs/history/code-review.md L10).
			// Only an explicit full-text attach is marked here; the backend gives every
			// other file the default for the model it is sent to, then the account's
			// Default Upload Mode.
			const full = opts.context === 'full';
			setFiles((fs) => [
				...fs,
				image && temporary
					? { itemId, type: 'image', name: file.name, size: file.size, status: 'uploading' }
					: {
							itemId,
							type: 'file',
							file: '',
							id: null,
							url: '',
							name: file.name,
							collection_name: '',
							status: 'uploading',
							size: file.size,
							error: '',
							...(full ? { context: 'full' } : {})
						}
			]);
			if (image) {
				try {
					let url = await readAsDataUrl(file);
					const size = imageTargetSize(settings as Record<string, any> | null, config);
					if (size) url = await scaleImage(url, size.width, size.height).catch(() => url);
					if (temporary) {
						patch(itemId, { url, status: 'uploaded' });
						return;
					}
					// A scaled image is a PNG now, whatever it was before.
					const blob = await (await fetch(url)).blob();
					file = new File([blob], file.name, { type: blob.type || file.type });
				} catch (e) {
					toast.error(`${e}`);
					drop(itemId);
					return;
				}
			}
			const language = (settings as { audio?: { stt?: { language?: string } } } | null)?.audio?.stt?.language;
			const metadata =
				(file.type.startsWith('audio/') || file.type.startsWith('video/')) && language
					? { language }
					: chatId
						? { chat_id: chatId }
						: null;
			try {
				const uploaded = await uploadFile(token, file, metadata, !image);
				if (!uploaded) throw new Error('Failed to upload file.');
				if (uploaded.error) toast.warning(`${uploaded.error}`);
				patch(itemId, {
					status: 'uploaded',
					file: uploaded,
					id: uploaded.id,
					url: `${uploaded.id}`,
					collection_name: uploaded.meta?.collection_name ?? uploaded.collection_name,
					content_type: uploaded.meta?.content_type ?? uploaded.content_type
				});
			} catch (e) {
				toast.error(`${e}`);
				drop(itemId);
			}
		},
		[token, config, settings, temporary, chatId, setFiles]
	);

	const addFiles = useCallback(
		/** `context: 'full'` attaches the whole text rather than retrieved parts (a pasted long text). */
		(list: File[], opts: { context?: 'full' } = {}) => {
			if (!canUploadFiles(user)) {
				toast.error('You do not have permission to upload files.');
				return;
			}
			const hasNonImage = list.some((f) => !f.type.startsWith('image/'));
			if (hasNonImage && !allCapable(selectedModels, models, 'file_upload')) {
				toast.error('Model(s) do not support file upload');
				return;
			}
			const maxCount = uploadCountLimit(config);
			if (maxCount !== null && ref.current.length + list.length > maxCount) {
				toast.error(`You can only chat with a maximum of ${maxCount} file(s) at a time.`);
				return;
			}
			const images = list.some((f) => f.type.startsWith('image/'));
			let accepted = list;
			// No selected model can read an image: refuse it, as the Svelte app did,
			// rather than upload one the provider rejects at send (#219). Some can:
			// keep it, with a warning.
			if (images && !anyCapable(selectedModels, models, 'vision')) {
				toast.error('Selected model(s) do not support image inputs');
				accepted = list.filter((f) => !f.type.startsWith('image/'));
			} else if (images && !allCapable(selectedModels, models, 'vision'))
				toast.warning('Model(s) are not vision capable');
			for (const f of accepted) void uploadOne(f, opts);
		},
		[user, selectedModels, models, config, uploadOne]
	);

	const addWeb = useCallback(
		async (urls: string[]) => {
			if (!canUploadWeb(user)) {
				toast.error('You do not have permission to upload web content.');
				return;
			}
			// Every page is listed before the first is fetched, so a clear (another
			// chat opened) meanwhile removes them all: one added later would land in
			// the next chat's list (#217). Each is then only patched or dropped.
			const items = urls.map((url) => ({ url, itemId: uuid() }));
			setFiles((fs) => [
				...fs,
				...items.map(({ url, itemId }) => ({
					itemId,
					type: 'text',
					name: url,
					collection_name: '',
					status: 'uploading' as const,
					context: 'full' as const,
					url,
					error: ''
				}))
			]);
			for (const { url, itemId } of items) {
				try {
					const res = await processUrl(token, url);
					if (!res) throw new Error('Failed to process the page.');
					const f = res.file;
					if ((res.type === 'image' || res.type === 'file') && f)
						patch(itemId, {
							status: 'uploaded',
							name: res.name ?? url,
							collection_name: res.collection_name ?? f.meta?.collection_name,
							type: res.type,
							file: f,
							id: f.id,
							url: `${f.id}`,
							content_type: f.meta?.content_type,
							size: f.meta?.size
						});
					else
						patch(itemId, {
							status: 'uploaded',
							name: res.name ?? url,
							collection_name: res.collection_name,
							file: { data: { content: res.content }, meta: { name: res.name ?? url, source: res.url ?? url } }
						});
				} catch (e) {
					toast.error(`${e}`);
					drop(itemId);
				}
			}
		},
		[token, user, setFiles]
	);

	/** A knowledge base, knowledge file, note or chat, attached by reference. */
	const addItem = useCallback(
		(item: ChatFile) => {
			if (ref.current.some((f) => f.id && f.id === item.id)) return;
			setFiles((fs) => [...fs, { ...item, itemId: uuid(), status: 'processed' }]);
		},
		[setFiles]
	);

	useUnsavedWork(files.length > 0, 'Files attached to a message you have not sent');
	return { files, setFiles, addFiles, addWeb, addItem, remove: drop, clear: () => setFiles([]) };
}
