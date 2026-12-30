import { DOMSerializer, type Fragment, type Schema } from '@tiptap/pm/model';

/**
 * A document's HTML, built in a document that loads nothing. TipTap's own
 * `getHTML()` builds it in the page's, where creating an `<img>` fetches it
 * even though it is never shown, so each edit to a note contacted the site.
 */
export function inertHtml(fragment: Fragment, schema: Schema): string {
	const doc = document.implementation.createHTMLDocument();
	const container = doc.createElement('div');
	container.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(fragment, { document: doc }));
	return container.innerHTML;
}
