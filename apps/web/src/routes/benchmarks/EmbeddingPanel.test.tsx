import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/apis/benchmarks';
import * as profilesApi from '@/lib/apis/benchmarks/profiles';
import { useAuthStore } from '@/lib/stores/authStore';
import { EmbeddingPanel } from './EmbeddingPanel';

vi.mock('@/lib/apis/benchmarks', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/apis/benchmarks')>()),
	getEmbedderStatus: vi.fn(),
	startEmbedder: vi.fn(),
	stopEmbedder: vi.fn(),
	checkServe: vi.fn(),
	getLiveStatus: vi.fn(),
	getRecentSweeps: vi.fn(),
	getPrescreenSweeps: vi.fn(),
	getTestsStatus: vi.fn(),
	getRetrievalStatus: vi.fn()
}));
vi.mock('@/lib/apis/benchmarks/profiles', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/apis/benchmarks/profiles')>()),
	listEmbeddingProfiles: vi.fn()
}));

const status = (over: Partial<api.EmbedderStatus> = {}): api.EmbedderStatus => ({
	running: false,
	ready: false,
	profile: null,
	model: null,
	config_id: null,
	port: 8092,
	log: [],
	ended: false,
	...over
});
const up = (over: Partial<api.EmbedderStatus> = {}) =>
	status({ running: true, ready: true, profile: 'qwen3-embed', model: 'qwen3-embed', config_id: 'e1f2a3b4', ...over });
const profile = (name: string, ngl = 0) => ({ profile: { name, display_name: `${name} display` }, version: { ngl } });

const renderPanel = (url = '/server') => {
	const router = createMemoryRouter([{ path: '/server', element: <EmbeddingPanel /> }], { initialEntries: [url] });
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	);
	return router;
};
const serve = () => screen.getByRole('button', { name: 'Serve embedding model' });

describe('EmbeddingPanel', () => {
	beforeEach(() => {
		useAuthStore.setState({ token: 'test-token' });
		vi.mocked(api.getEmbedderStatus).mockResolvedValue(status());
		vi.mocked(profilesApi.listEmbeddingProfiles).mockResolvedValue([
			profile('qwen3-embed'),
			profile('other-embed', 99)
		] as never);
		vi.mocked(api.checkServe).mockResolvedValue({ running: false } as never);
		vi.mocked(api.getLiveStatus).mockResolvedValue({ run: null } as never);
		vi.mocked(api.getRecentSweeps).mockResolvedValue({ running: false } as never);
		vi.mocked(api.getPrescreenSweeps).mockResolvedValue({ running: false } as never);
		vi.mocked(api.getTestsStatus).mockResolvedValue({ active: false, job: null } as never);
		vi.mocked(api.getRetrievalStatus).mockResolvedValue({ active: false, job: null });
	});
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		useAuthStore.setState({ token: null });
	});

	it('serves the chosen profile, kept in the address apart from the chat model’s', async () => {
		vi.mocked(api.startEmbedder).mockImplementation(async () => {
			vi.mocked(api.getEmbedderStatus).mockResolvedValue(up({ ready: false, log: ['loading model'] }));
			return { started: true };
		});
		const router = renderPanel('/server?profile=qwen4');
		expect(await screen.findByText('Not serving')).toBeInTheDocument();
		expect(await screen.findByText(/on port 8092. It runs on the CPU only/)).toBeInTheDocument();
		fireEvent.keyDown(screen.getByRole('combobox', { name: 'Profile' }), { key: 'Enter' });
		fireEvent.click(await screen.findByRole('option', { name: /^other-embed/ }));
		expect(router.state.location.search).toBe('?profile=qwen4&embed=other-embed');
		// Only a profile that stays off the GPU is said to.
		expect(screen.queryByText(/CPU only/)).toBeNull();
		fireEvent.click(serve());
		expect(await screen.findByText('Loading')).toBeInTheDocument();
		expect(api.startEmbedder).toHaveBeenCalledWith('test-token', 'other-embed');
		// The log is open while it loads.
		expect(screen.getByText('loading model')).toBeInTheDocument();
	});

	it('shows what is served and stops it', async () => {
		vi.mocked(api.getEmbedderStatus).mockResolvedValue(up());
		vi.mocked(api.stopEmbedder).mockImplementation(async () => {
			vi.mocked(api.getEmbedderStatus).mockResolvedValue(status());
			return { stopped: true };
		});
		renderPanel();
		expect(await screen.findByText('Serving')).toBeInTheDocument();
		expect(screen.getByText('e1f2a3b4')).toBeInTheDocument();
		expect(screen.getByText('Nothing right now')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: /^Embedding endpoint/ }));
		expect(screen.getByText('http://127.0.0.1:8092/v1')).toBeInTheDocument();
		const stop = screen.getByRole('button', { name: 'Stop embedding model' });
		stop.focus();
		fireEvent.click(stop);
		await waitFor(() => expect(api.stopEmbedder).toHaveBeenCalledWith('test-token'));
		// The same button serves again, and still has the focus.
		await waitFor(() => expect(serve()).toHaveFocus());
	});

	it('holds Stop while a retrieval run uses it', async () => {
		vi.mocked(api.getEmbedderStatus).mockResolvedValue(up());
		vi.mocked(api.getRetrievalStatus).mockResolvedValue({ active: true, job: 'run' });
		renderPanel();
		expect(await screen.findByText('A retrieval run')).toBeInTheDocument();
		expect(screen.getByText(/Retrieval running. The embedding model can be stopped when it ends/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Stop embedding model' })).toBeDisabled();
	});

	it('holds Serve during any benchmark job, but not Stop during a test run', async () => {
		vi.mocked(api.getTestsStatus).mockResolvedValue({ active: true, job: 'run', progress: null } as never);
		renderPanel();
		expect(
			await screen.findByText(/Tests running. The embedding model can be served when it ends/)
		).toBeInTheDocument();
		expect(serve()).toBeDisabled();
		cleanup();
		vi.mocked(api.getEmbedderStatus).mockResolvedValue(up());
		renderPanel();
		expect(await screen.findByRole('button', { name: 'Stop embedding model' })).toBeEnabled();
	});

	it('says why it did not start, and explains one that stopped on its own', async () => {
		vi.mocked(api.getEmbedderStatus).mockResolvedValue(status({ ended: true, log: ['error: could not load'] }));
		vi.mocked(api.startEmbedder).mockRejectedValue('something is using port 8092');
		renderPanel();
		expect(await screen.findByText('The embedding model stopped on its own')).toBeInTheDocument();
		expect(screen.getByText('error: could not load')).toBeInTheDocument();
		await waitFor(() => expect(serve()).toBeEnabled());
		fireEvent.click(serve());
		expect(
			await screen.findByText("Couldn't start the embedding model: something is using port 8092")
		).toBeInTheDocument();
	});

	it('says when there is nothing to serve, or when its state or profiles cannot be read', async () => {
		vi.mocked(profilesApi.listEmbeddingProfiles).mockResolvedValue([]);
		renderPanel();
		expect(await screen.findByText('There is no embedding profile to serve.')).toBeInTheDocument();
		expect(serve()).toBeDisabled();
		cleanup();
		vi.mocked(profilesApi.listEmbeddingProfiles).mockRejectedValue('database unavailable');
		vi.mocked(api.getEmbedderStatus).mockRejectedValue('database unavailable');
		renderPanel();
		expect(await screen.findByText("Couldn't load embedding profiles")).toBeInTheDocument();
		expect(await screen.findByText("Couldn't load the embedding model’s state")).toBeInTheDocument();
	});
});
