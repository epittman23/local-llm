import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerPage, ToServerPage } from './ServerPage';

const gate = vi.hoisted(() => ({ value: 'allowed' }));
vi.mock('./useBenchmarksGate', () => ({ useBenchmarksGate: () => gate.value }));
vi.mock('./ChatModelPanel', () => ({ ChatModelPanel: () => <p>chat model</p> }));
vi.mock('./LivePanel', () => ({ LivePanel: () => <p>live</p> }));
vi.mock('./EmbeddingPanel', () => ({ EmbeddingPanel: () => <p>embedding model</p> }));

const renderAt = (url: string) => {
	const router = createMemoryRouter(
		[
			{ path: '/server', element: <ServerPage /> },
			{ path: '/benchmarks/serve', element: <ToServerPage /> },
			{ path: '/benchmarks/live', element: <ToServerPage /> }
		],
		{ initialEntries: ['/before', url], initialIndex: 1 }
	);
	render(<RouterProvider router={router} />);
	return router;
};

describe('ServerPage', () => {
	afterEach(() => {
		cleanup();
		gate.value = 'allowed';
	});

	it('holds the chat model, its telemetry and the embedding model, in that order', () => {
		renderAt('/server');
		expect(screen.getByRole('heading', { level: 1, name: 'Server' })).toBeInTheDocument();
		expect(screen.getAllByText(/^(chat model|live|embedding model)$/).map((e) => e.textContent)).toEqual([
			'chat model',
			'live',
			'embedding model'
		]);
	});

	it('shows nothing of itself until the account is known to see it', () => {
		gate.value = 'pending';
		renderAt('/server');
		expect(screen.getByRole('status').textContent).toBe('Loading server');
		expect(screen.queryByText('chat model')).toBeNull();
	});

	it.each([
		'/benchmarks/serve?profile=qwen4&ngl=22&spec=off',
		'/benchmarks/serve?edit=qwen4&def.ngl=22&note=From%20pre-screen',
		'/benchmarks/live'
	])('takes an old address here with its whole query, and Back does not return to it (%s)', async (old) => {
		const router = renderAt(old);
		expect(await screen.findByText('chat model')).toBeInTheDocument();
		expect(router.state.location.pathname).toBe('/server');
		expect(router.state.location.search).toBe(old.includes('?') ? old.slice(old.indexOf('?')) : '');
		expect(router.state.historyAction).toBe('REPLACE');
	});
});
