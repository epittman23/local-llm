// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Schema } from '@tiptap/pm/model';
import type { NodeViewProps } from '@tiptap/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from '@/components/chat/markdown/Markdown';
import { TooltipProvider } from '@/components/ui/tooltip';
import { inertHtml } from '@/lib/editor/inertHtml';
import { useOutsideMediaStore } from '@/lib/ui/outsideMedia';
import { ImageView } from './RichTextImage';

vi.mock('@tiptap/react', async (original) => ({
	...(await original<typeof import('@tiptap/react')>()),
	NodeViewWrapper: (props: object) => <div {...props} />
}));

const H = 'https://evil.example';
const media = (root: ParentNode) => [...root.querySelectorAll('img, video, audio, iframe')];
const show = (content: string) =>
	render(
		<QueryClientProvider client={new QueryClient()}>
			<MemoryRouter>
				<TooltipProvider>
					<Markdown id="m" content={content} />
				</TooltipProvider>
			</MemoryRouter>
		</QueryClientProvider>
	);

beforeEach(() => useOutsideMediaStore.setState({ allowed: new Set() }));

describe('outside media in rendered Markdown', () => {
	it.each([
		['an image', `![a cat](${H}/a)`, 'Load image', `${H}/a`],
		['a protocol-relative image', '![](//evil.example/a)', 'Load image', '//evil.example/a'],
		['a video', `<div><video>${H}/a.mp4</video></div>`, 'Load video', `${H}/a.mp4`],
		['an audio file', `<div><audio>${H}/a.mp3</audio></div>`, 'Load audio', `${H}/a.mp3`],
		['a page', `<iframe src="${H}/a"></iframe>`, 'Load page', `${H}/a`],
		[
			'a YouTube video',
			'<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>',
			'Load video',
			'https://www.youtube.com/embed/abcdefghijk'
		]
	])('asks before it loads %s', (_, content, name, src) => {
		const { container } = show(content);
		expect(media(container)).toEqual([]);
		fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name} from `) }));
		expect(media(container).map((m) => m.getAttribute('src'))).toEqual([src]);
		expect(document.activeElement?.contains(media(container)[0])).toBe(true);
	});

	it("shows this server's own files at once", () => {
		const { container } = show('![x](/api/v1/files/1/content)');
		expect(media(container)).toHaveLength(1);
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('asks again for another address on a site that was allowed', () => {
		const { container, unmount } = show(`![x](${H}/a)`);
		fireEvent.click(screen.getByRole('button'));
		expect(media(container)).toHaveLength(1);
		unmount();
		const next = show(`![x](${H}/a?q=secret)`);
		expect(media(next.container)).toEqual([]);
	});

	it('keeps a linked image out of the link until it is loaded', () => {
		const { container } = show(`[![cat](${H}/a)](https://ok.example)`);
		expect(screen.getByRole('link', { name: 'cat' })).toHaveAttribute('href', 'https://ok.example');
		const button = screen.getByRole('button');
		expect(button.closest('a')).toBeNull();
		fireEvent.click(button);
		expect(container.querySelector('a img')).toHaveAttribute('src', `${H}/a`);
		expect(document.activeElement).toBe(container.querySelector('a'));
	});

	it('puts no player, frame or button inside a link', () => {
		const { container } = show(`[<!-- <iframe src="${H}/a"></iframe> -->](/c/other)`);
		expect(media(container)).toEqual([]);
		expect(screen.queryByRole('button')).toBeNull();
	});

	it.each(['data:text/html,x', 'da\tta:text/html,x'])('asks before it shows the inline page %j', (src) => {
		const { container } = show(`<iframe src="${src}"></iframe>`);
		expect(media(container)).toEqual([]);
		expect(screen.getByRole('button', { name: 'Load page from data:' })).toBeInTheDocument();
	});
});

describe('a picture in a note', () => {
	const node = (src: string) => ({ node: { attrs: { src, alt: 'cat', title: null } } }) as unknown as NodeViewProps;
	it('asks before it loads one from another site', () => {
		const { container } = render(<ImageView {...node(`${H}/a`)} />);
		expect(media(container)).toEqual([]);
		fireEvent.click(screen.getByRole('button', { name: 'Load image from evil.example' }));
		expect(container.querySelector('img')).toHaveAttribute('src', `${H}/a`);
	});
	it('shows an inline one at once', () => {
		const { container } = render(<ImageView {...node('data:image/png;base64,AA')} />);
		expect(media(container)).toHaveLength(1);
	});
	it('is written to HTML without creating it in the page', () => {
		const schema = new Schema({
			nodes: { doc: { content: 'img*' }, text: {}, img: { attrs: { src: {} }, toDOM: (n) => ['img', n.attrs] } }
		});
		const create = vi.spyOn(document, 'createElement');
		const doc = schema.node('doc', null, [schema.node('img', { src: `${H}/a` })]);
		expect(inertHtml(doc.content, schema)).toBe(`<img src="${H}/a">`);
		expect(create).not.toHaveBeenCalled();
		create.mockRestore();
	});
});
