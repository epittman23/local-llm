// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerUnreachableError } from '@/lib/apis/errors';
import {
	answerPendingWorkspace,
	getPendingWorkspaceIds,
	getPendingWorkspaces,
	getSandboxOutputHtml,
	getSandboxOutputText,
	getWorkspaceFileBlob,
	getWorkspaceFileText,
	getWorkspaceHtml,
	getWorkspaceTree,
	getWorkspaceZip,
	WorkspaceRequestError,
	writeBackOutput
} from './index';

const stubFetch = (respond: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
	const fetch = vi.fn(async (url: string, init?: RequestInit) => respond(url, init));
	vi.stubGlobal('fetch', fetch);
	return fetch;
};

/** A body streamed in the given chunks, recording whether the reader cancelled it. */
function chunked(chunks: Uint8Array[]) {
	const state = { pulled: 0, cancelled: false };
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (state.pulled < chunks.length) controller.enqueue(chunks[state.pulled++]);
			else controller.close();
		},
		cancel() {
			state.cancelled = true;
		}
	});
	return { body, state };
}

afterEach(() => vi.unstubAllGlobals());

describe('getSandboxOutputHtml', () => {
	it('asks the outputs route with the token and returns the document', async () => {
		const fetch = stubFetch(() => Response.json({ html: '<p>x</p>' }));
		expect(await getSandboxOutputHtml('tok', 'a/b')).toBe('<p>x</p>');
		const [url, init] = fetch.mock.calls[0];
		expect(url).toBe('/api/v1/sandbox/outputs/a%2Fb/html');
		expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok');
	});
	it('throws the refusal body, a body without a document, and an unreachable server', async () => {
		stubFetch(() => Response.json({ detail: 'too big' }, { status: 413 }));
		await expect(getSandboxOutputHtml('t', 'x')).rejects.toEqual({ detail: 'too big' });
		stubFetch(() => Response.json({}));
		await expect(getSandboxOutputHtml('t', 'x')).rejects.toThrow('The server sent no document');
		stubFetch(() => Promise.reject(new TypeError('failed')));
		await expect(getSandboxOutputHtml('t', 'x')).rejects.toBeInstanceOf(ServerUnreachableError);
	});
});

describe('getSandboxOutputText', () => {
	it('keeps a leading byte-order mark, so an edited file saves with it', async () => {
		stubFetch(() => new Response(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x2c, 0x62, 0x0a])));
		expect(await getSandboxOutputText('tok', 'f', 100)).toEqual({ text: '\uFEFFa,b\n', truncated: false });
	});

	const enc = new TextEncoder();

	it('reads a file under the cap whole', async () => {
		const fetch = stubFetch(() => new Response('print(1)\n'));
		expect(await getSandboxOutputText('tok', 'f', 100)).toEqual({ text: 'print(1)\n', truncated: false });
		expect(fetch.mock.calls[0][0]).toBe('/api/v1/files/f/content');
	});
	it('stops reading at the cap, cancels the rest, and never shows half a character', async () => {
		// "é" is two bytes, and a cap of 4 cuts it in half.
		const { body, state } = chunked([enc.encode('abcé'), enc.encode('more'), enc.encode('never read')]);
		stubFetch(() => new Response(body));
		expect(await getSandboxOutputText('t', 'f', 4)).toEqual({ text: 'abc', truncated: true });
		expect(state.cancelled).toBe(true);
		// The stream may buffer one chunk ahead, never the rest.
		expect(state.pulled).toBeLessThan(3);
		const exact = chunked([enc.encode('abcd'), enc.encode('e')]);
		stubFetch(() => new Response(exact.body));
		expect(await getSandboxOutputText('t', 'f', 4)).toEqual({ text: 'abcd', truncated: true });
	});
	it('passes the signal on, and stops reading and cancels the body when it aborts', async () => {
		const abort = new AbortController();
		const { body, state } = chunked([enc.encode('ab'), enc.encode('cd'), enc.encode('ef'), enc.encode('gh')]);
		// A fetch that ignores the signal, so the read loop's own check is what stops it.
		const fetch = stubFetch(() => new Response(body));
		const reading = getSandboxOutputText('t', 'f', 100, abort.signal);
		abort.abort();
		await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
		expect(state.cancelled).toBe(true);
		expect(fetch.mock.calls[0][1]?.signal).toBe(abort.signal);
		const htmlFetch = stubFetch(() => Response.json({ html: 'x' }));
		await getSandboxOutputHtml('t', 'f', abort.signal);
		expect(htmlFetch.mock.calls[0][1]?.signal).toBe(abort.signal);
	});
	it('reads a response without a stream from its buffer', async () => {
		const response = new Response('abcdef');
		Object.defineProperty(response, 'body', { value: null });
		stubFetch(() => response);
		expect(await getSandboxOutputText('t', 'f', 3)).toEqual({ text: 'abc', truncated: true });
	});
	it('throws a refusal body and an unreachable server', async () => {
		stubFetch(() => Response.json({ detail: 'Not found' }, { status: 404 }));
		await expect(getSandboxOutputText('t', 'f', 3)).rejects.toEqual({ detail: 'Not found' });
		stubFetch(() => Promise.reject(new TypeError('failed')));
		await expect(getSandboxOutputText('t', 'f', 3)).rejects.toBeInstanceOf(ServerUnreachableError);
	});
});

describe('the pending workspace routes', () => {
	it('reads the pending ids, and a body without them as none', async () => {
		const fetch = stubFetch(() => Response.json({ ids: ['a', 3, 'b'] }));
		expect(await getPendingWorkspaceIds('tok')).toEqual(['a', 'b']);
		const [url, init] = fetch.mock.calls[0];
		expect(url).toBe('/api/v1/sandbox/pending/ids');
		expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok');
		stubFetch(() => Response.json({ items: [], total: 0 }));
		expect(await getPendingWorkspaceIds('tok')).toEqual([]);
		stubFetch(() => new Response('not json'));
		expect(await getPendingWorkspaceIds('tok')).toEqual([]);
	});
	it('reads the pending workspaces, filling what a body leaves out', async () => {
		const item = { id: 'w1', reason: 'expired' };
		const fetch = stubFetch(() => Response.json({ pending: [item], max_workspaces: 20, retention_days: 7 }));
		expect(await getPendingWorkspaces('tok')).toEqual({ pending: [item], max_workspaces: 20, retention_days: 7 });
		expect(fetch.mock.calls[0][0]).toBe('/api/v1/sandbox/pending');
		stubFetch(() => Response.json({}));
		expect(await getPendingWorkspaces('tok')).toEqual({ pending: [], max_workspaces: null, retention_days: null });
	});
	it('posts an answer, naming another workspace only when it is another', async () => {
		const fetch = stubFetch(() => Response.json({ ok: true }));
		await answerPendingWorkspace('tok', 'w/1', 'remove', 7, 'w2');
		await answerPendingWorkspace('tok', 'w1', 'remove', 7, 'w1');
		await answerPendingWorkspace('tok', 'w1', 'keep', 8);
		expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, JSON.parse(String(init?.body))])).toEqual([
			['/api/v1/sandbox/pending/w%2F1', 'POST', { action: 'remove', since: 7, workspace: 'w2' }],
			['/api/v1/sandbox/pending/w1', 'POST', { action: 'remove', since: 7 }],
			['/api/v1/sandbox/pending/w1', 'POST', { action: 'keep', since: 8 }]
		]);
	});
	it('throws a refusal body and an unreachable server', async () => {
		stubFetch(() => Response.json({ detail: 'busy' }, { status: 409 }));
		await expect(answerPendingWorkspace('t', 'w', 'remove', 1)).rejects.toEqual({ detail: 'busy' });
		await expect(getPendingWorkspaces('t')).rejects.toEqual({ detail: 'busy' });
		await expect(getPendingWorkspaceIds('t')).rejects.toEqual({ detail: 'busy' });
		stubFetch(() => Promise.reject(new TypeError('failed')));
		await expect(answerPendingWorkspace('t', 'w', 'keep', 1)).rejects.toBeInstanceOf(ServerUnreachableError);
		await expect(getPendingWorkspaces('t')).rejects.toBeInstanceOf(ServerUnreachableError);
		await expect(getPendingWorkspaceIds('t')).rejects.toBeInstanceOf(ServerUnreachableError);
	});
});

describe('writeBackOutput', () => {
	it('posts only `force` to the write-back route with the token', async () => {
		const fetch = stubFetch(() => Response.json({ path: 'outputs/a.html', bytes: 4 }));
		expect(await writeBackOutput('tok', 'a/b', true)).toEqual({ status: 'written', path: 'outputs/a.html', bytes: 4 });
		const [url, init] = fetch.mock.calls[0];
		expect(url).toBe('/api/v1/sandbox/outputs/a%2Fb/write-back');
		expect(init?.method).toBe('POST');
		expect(JSON.parse(String(init?.body))).toEqual({ force: true });
		expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok');
	});
	it('does not force by default', async () => {
		const fetch = stubFetch(() => Response.json({ path: 'outputs/a', bytes: 1 }));
		await writeBackOutput('t', 'x');
		expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ force: false });
	});
	it('returns the two 409s as results', async () => {
		stubFetch(() => Response.json({ code: 'changed', missing: true, detail: 'd' }, { status: 409 }));
		expect(await writeBackOutput('t', 'x')).toEqual({ status: 'changed', missing: true });
		stubFetch(() => Response.json({ code: 'changed', detail: 'd' }, { status: 409 }));
		expect(await writeBackOutput('t', 'x')).toEqual({ status: 'changed', missing: false });
		stubFetch(() => Response.json({ code: 'busy', detail: 'd' }, { status: 409 }));
		expect(await writeBackOutput('t', 'x')).toEqual({ status: 'busy' });
	});
	it('throws any other refusal, an unknown 409 and an unreachable server', async () => {
		stubFetch(() => Response.json({ detail: 'no' }, { status: 503 }));
		await expect(writeBackOutput('t', 'x')).rejects.toEqual({ detail: 'no' });
		stubFetch(() => Response.json({ detail: 'odd' }, { status: 409 }));
		await expect(writeBackOutput('t', 'x')).rejects.toEqual({ detail: 'odd' });
		stubFetch(() => new Response('nope', { status: 409 }));
		await expect(writeBackOutput('t', 'x')).rejects.toEqual({ detail: '409 Conflict' });
		stubFetch(() => Promise.reject(new TypeError('failed')));
		await expect(writeBackOutput('t', 'x')).rejects.toBeInstanceOf(ServerUnreachableError);
	});
});

describe('the workspace browsing routes', () => {
	it('lists a folder of the chat, the root as the empty path, with the token', async () => {
		const fetch = stubFetch(() => Response.json({ path: '/workspace', entries: [], truncated: false }));
		expect(await getWorkspaceTree('tok', 'c/1', '')).toEqual({ path: '/workspace', entries: [], truncated: false });
		await getWorkspaceTree('tok', 'c1', '/workspace/a b&c');
		const [url, init] = fetch.mock.calls[0];
		expect(url).toBe('/api/v1/sandbox/chats/c%2F1/tree?path=');
		expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok');
		expect(fetch.mock.calls[1][0]).toBe('/api/v1/sandbox/chats/c1/tree?path=%2Fworkspace%2Fa%20b%26c');
	});

	it("throws a refusal with its status and the server's words, and an unreachable server", async () => {
		stubFetch(() =>
			Response.json({ detail: 'The agent is using the workspace. Try again in a moment.' }, { status: 409 })
		);
		const busy = await getWorkspaceTree('t', 'c1', '').catch((e: unknown) => e);
		expect(busy).toBeInstanceOf(WorkspaceRequestError);
		expect(WorkspaceRequestError.statusOf(busy)).toBe(409);
		expect(String(busy)).toBe('The agent is using the workspace. Try again in a moment.');
		stubFetch(() => new Response('<h1>bad gateway</h1>', { status: 502, statusText: 'Bad Gateway' }));
		const proxy = await getWorkspaceTree('t', 'c1', '').catch((e: unknown) => e);
		expect(WorkspaceRequestError.statusOf(proxy)).toBe(502);
		expect(String(proxy)).toBe('502 Bad Gateway: bad gateway');
		stubFetch(() => Promise.reject(new TypeError('failed')));
		const down = await getWorkspaceTree('t', 'c1', '').catch((e: unknown) => e);
		expect(down).toBeInstanceOf(ServerUnreachableError);
		expect(WorkspaceRequestError.statusOf(down)).toBeNull();
	});

	it('reads a file as capped text, as bytes, and as a page for the frame', async () => {
		const fetch = stubFetch((url) =>
			url.includes('as=html') ? Response.json({ document: '<p>page</p>' }) : new Response('abcdef')
		);
		expect(await getWorkspaceFileText('t', 'c1', '/workspace/a.txt', 3)).toEqual({ text: 'abc', truncated: true });
		// The canvas asks for at most its view limit; the server refuses a larger file before reading it.
		expect(fetch.mock.calls[0][0]).toBe(
			`/api/v1/sandbox/chats/c1/file?path=%2Fworkspace%2Fa.txt&max_bytes=${10 * 1024 * 1024}`
		);
		expect(await (await getWorkspaceFileBlob('t', 'c1', '/workspace/a.txt')).text()).toBe('abcdef');
		expect(fetch.mock.calls[1][0]).toBe('/api/v1/sandbox/chats/c1/file?path=%2Fworkspace%2Fa.txt');
		expect(await getWorkspaceHtml('t', 'c1', '/workspace/r.html')).toBe('<p>page</p>');
		expect(fetch.mock.calls[2][0]).toBe('/api/v1/sandbox/chats/c1/file?path=%2Fworkspace%2Fr.html&as=html');
		await getWorkspaceFileBlob('t', 'c1', '/workspace/p.png', undefined, true);
		expect(fetch.mock.calls[3][0]).toBe(
			`/api/v1/sandbox/chats/c1/file?path=%2Fworkspace%2Fp.png&max_bytes=${10 * 1024 * 1024}`
		);
	});

	it('reads a page sent as html too, and refuses a body without one', async () => {
		stubFetch(() => Response.json({ html: '<p>x</p>' }));
		expect(await getWorkspaceHtml('t', 'c1', '/workspace/r.html')).toBe('<p>x</p>');
		stubFetch(() => Response.json({}));
		await expect(getWorkspaceHtml('t', 'c1', '/workspace/r.html')).rejects.toThrow('The server sent no document');
	});

	it('zips a folder, and says when it is too large', async () => {
		const fetch = stubFetch(() => new Response(new Uint8Array([0x50, 0x4b])));
		expect((await getWorkspaceZip('t', 'c1', '/workspace/data')).size).toBe(2);
		expect(fetch.mock.calls[0][0]).toBe('/api/v1/sandbox/chats/c1/zip?path=%2Fworkspace%2Fdata');
		stubFetch(() => Response.json({ detail: 'Too large' }, { status: 413 }));
		expect(WorkspaceRequestError.statusOf(await getWorkspaceZip('t', 'c1', '').catch((e: unknown) => e))).toBe(413);
	});
});
