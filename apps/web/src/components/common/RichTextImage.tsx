import Image from '@tiptap/extension-image';
import { type NodeViewProps, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import { outsideUrl } from '@/lib/ui/outsideMedia';
import { OutsideMedia } from './OutsideMedia';

/** A note's picture. One on another site asks first (CNT-9); loading it changes nothing in the note. */
export function ImageView({ node }: NodeViewProps) {
	const { src, alt, title } = node.attrs as { src: string | null; alt: string | null; title: string | null };
	const outside = outsideUrl(src);
	return (
		<NodeViewWrapper data-slot="note-image">
			<OutsideMedia kind="image" urls={outside ? [outside] : []} label={alt ?? undefined}>
				<img src={src ?? undefined} alt={alt ?? ''} title={title ?? undefined} referrerPolicy="no-referrer" />
			</OutsideMedia>
		</NodeViewWrapper>
	);
}

export const RichTextImage = Image.extend({
	addNodeView() {
		return ReactNodeViewRenderer(ImageView);
	}
});
