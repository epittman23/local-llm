import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ModelSelector } from './ModelSelector';
import { groupModels, notServed } from './localModels';
import { LOAD_LIMIT_MS, LOAD_POLL_MS, ServeModelDialog } from './ServeModelDialog';
import type { ChatModel } from './useModels';

const api = vi.hoisted(() => ({
	previewSwitch: vi.fn(),
	switchServe: vi.fn(),
	checkServe: vi.fn(),
	getModels: vi.fn()
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/apis/benchmarks', () => ({
	previewSwitch: api.previewSwitch,
	switchServe: api.switchServe,
	checkServe: api.checkServe
}));
vi.mock('@/lib/apis', () => ({ getModels: api.getModels }));
vi.mock('@/lib/stores/authStore', () => ({
	useAuthStore: (sel: (s: unknown) => unknown) => sel({ token: 't', user: { id: 'u1', role: 'admin' } })
}));
vi.mock('@/lib/settings/userSettings', () => ({ useUserSettings: () => ({ settings: {}, update: vi.fn() }) }));
vi.mock('@/lib/stores/configStore', () => ({ useConfigStore: (sel: (s: unknown) => unknown) => sel({ config: {} }) }));
vi.mock('@/lib/useShortcuts', () => ({ useKeybindings: () => ({}) }));

const LING: ChatModel = {
	id: 'ling3-chat',
	name: 'Ling 3',
	info: { base_model_id: 'ling-3.0-tiny' },
	local: { profile: 'ling3', alias: 'ling-3.0-tiny', served: false }
};
const QWEN4: ChatModel = {
	id: 'qwen4-chat',
	name: 'Qwen 4',
	info: { base_model_id: 'qwen4-35b-a3b' },
	local: { profile: 'qwen4', alias: 'qwen4-35b-a3b', served: true }
};
const CODER: ChatModel = { id: 'coder', name: 'Coder', info: { base_model_id: 'qwen/qwen3.6-27b' } };

const providers = (node: React.ReactNode) => (
	<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
		<MemoryRouter>
			<TooltipProvider>{node}</TooltipProvider>
		</MemoryRouter>
	</QueryClientProvider>
);

beforeEach(() => {
	api.previewSwitch.mockResolvedValue({
		current: { profile: 'qwen4', model: 'qwen4-35b-a3b' },
		jobs: [],
		blocked: null
	});
	api.switchServe.mockResolvedValue({ started: true });
	api.checkServe.mockResolvedValue({ running: true, profile: 'ling3', ready: true });
	api.getModels.mockResolvedValue([CODER, { ...LING, local: { ...LING.local, served: true } }]);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	for (const f of [...Object.values(api), toast.error, toast.success]) f.mockReset();
});

describe('local models (#1240)', () => {
	it('groups cloud and local models in the list order and knows which are not served', () => {
		expect(groupModels([LING, CODER, QWEN4])).toEqual({ cloud: [CODER], local: [LING, QWEN4] });
		expect([LING, QWEN4, CODER].map(notServed)).toEqual([true, false, false]);
	});
});

describe('ModelSelector with local models (#1240)', () => {
	const show = (models: ChatModel[]) => {
		const onChange = vi.fn();
		render(providers(<ModelSelector models={models} selected={['coder']} onChange={onChange} />));
		fireEvent.click(screen.getByRole('button', { name: 'Model: Coder' }));
		return onChange;
	};

	it('lists Cloud and Local under headings, a model not served dimmed and saying so', () => {
		show([CODER, LING, QWEN4]);
		const headings = Array.from(document.querySelectorAll('[cmdk-group-heading]')).map((h) => h.textContent);
		expect(headings).toEqual(['Cloud', 'Local']);
		const ling = screen.getByRole('option', { name: /Ling 3/ });
		expect(ling).toHaveTextContent('Not being served');
		expect(ling).toHaveAttribute('data-not-served', 'true');
		expect(ling.className).toContain('text-foreground-muted');
		expect(screen.getByRole('option', { name: /Qwen 4/ })).not.toHaveAttribute('data-not-served');
	});

	it('shows no headings when every model is cloud', () => {
		show([CODER]);
		expect(screen.queryByText('Cloud')).toBeNull();
	});

	it('opens the dialog for a model not served instead of choosing it, and chooses a served one at once', async () => {
		const onChange = show([CODER, LING, QWEN4]);
		fireEvent.click(screen.getByRole('option', { name: /Ling 3/ }));
		expect(onChange).not.toHaveBeenCalled();
		expect(await screen.findByRole('dialog', { name: 'This model is not being served. Serve it now?' })).toBeVisible();
		expect(api.previewSwitch).toHaveBeenCalledWith('t', 'ling3');

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		fireEvent.click(screen.getByRole('button', { name: 'Model: Coder' }));
		fireEvent.click(screen.getByRole('option', { name: /Qwen 4/ }));
		expect(onChange).toHaveBeenCalledWith(['qwen4-chat']);
	});

	it('switches the chat to the model once it has loaded', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const onChange = show([CODER, LING, QWEN4]);
		fireEvent.click(screen.getByRole('option', { name: /Ling 3/ }));
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_POLL_MS);
		});
		await waitFor(() => expect(onChange).toHaveBeenCalledWith(['ling3-chat']));
		expect(api.switchServe).toHaveBeenCalledWith('t', 'ling3', []);
		expect(api.getModels).toHaveBeenCalledWith('t', null, false, true);
		expect(toast.success).toHaveBeenCalledWith('Now serving Ling 3');
		expect(screen.queryByRole('dialog')).toBeNull();
	});
});

describe('ServeModelDialog (#1240)', () => {
	const show = (props: Partial<Parameters<typeof ServeModelDialog>[0]> = {}) => {
		const handlers = { onOpenChange: vi.fn(), onServed: vi.fn(), onDone: vi.fn() };
		const view = render(providers(<ServeModelDialog model={LING} open {...handlers} {...props} />));
		return { ...handlers, view };
	};

	it('names the model it stops, and the Server page link fills its form', async () => {
		show();
		expect(await screen.findByText('Serving it stops qwen4-35b-a3b, and any reply it is writing.')).toBeVisible();
		expect(screen.getByRole('link', { name: 'Open the Server page' })).toHaveAttribute(
			'href',
			'/benchmarks/serve?profile=ling3'
		);
		expect(screen.getByRole('button', { name: 'Serve now' })).toBeEnabled();
	});

	it('says when nothing is being served', async () => {
		api.previewSwitch.mockResolvedValue({ current: null, jobs: [], blocked: null });
		show();
		expect(await screen.findByText('Nothing is being served now.')).toBeVisible();
	});

	it('warns about each running job and confirms stopping them on Serve now (decisions 4 and 6)', async () => {
		api.previewSwitch.mockResolvedValue({
			current: { profile: 'qwen4', model: 'qwen4-35b-a3b' },
			jobs: ['tests', 'tune', 'prescreen', 'retrieval'],
			blocked: null
		});
		show();
		expect(await screen.findByText('The Tests run on qwen4-35b-a3b will stop.')).toBeVisible();
		expect(screen.getByText('The Tune sweep will stop; it can be resumed from the Tune page.')).toBeVisible();
		expect(screen.getByText('The pre-screen will stop.')).toBeVisible();
		expect(screen.getByText('The retrieval job will stop; the setups it has finished are kept.')).toBeVisible();
		fireEvent.click(screen.getByRole('button', { name: 'Serve now' }));
		const confirmed = ['tests', 'tune', 'prescreen', 'retrieval'];
		await waitFor(() => expect(api.switchServe).toHaveBeenCalledWith('t', 'ling3', confirmed));
	});

	it('offers no Serve now when something else holds the server, and keeps the reason behind Details', async () => {
		api.previewSwitch.mockResolvedValue({ current: null, jobs: [], blocked: 'something is serving on port 8090' });
		show();
		expect(await screen.findByText(/something this app did not start is using the local server/)).toBeVisible();
		expect(screen.getByText('something is serving on port 8090')).not.toBeVisible();
		expect(screen.queryByRole('button', { name: 'Serve now' })).toBeNull();
		expect(screen.getByRole('link', { name: 'Open the Server page' })).toBeVisible();
	});

	it('says it could not check, with Try again', async () => {
		api.previewSwitch.mockRejectedValueOnce('database unreachable');
		show();
		expect(await screen.findByText(/Couldn't check what is being served/)).toBeVisible();
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('button', { name: 'Serve now' })).toBeVisible();
	});

	it('shows the loading state, then a refused start with its details and Try again', async () => {
		let refuse: (e: unknown) => void = () => {};
		api.switchServe.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
		show();
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		expect(await screen.findByText(/Loading Ling 3\. A large model can take a few minutes/)).toBeVisible();
		expect(screen.getByRole('button', { name: 'Keep chatting' })).toBeVisible();
		await act(async () => refuse('a pre-screen is running'));
		expect(await screen.findByText('Ling 3 could not be served. The server would not start it.')).toBeVisible();
		expect(screen.getByText('a pre-screen is running')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('button', { name: 'Serve now' })).toBeVisible();
	});

	it('says so when the server stops while loading', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		api.checkServe.mockResolvedValue({ running: false });
		show();
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_POLL_MS);
		});
		expect(await screen.findByText(/The server stopped while it loaded/)).toBeVisible();
	});

	it('keeps waiting through a load and a missed check, and gives up after the limit', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		api.checkServe.mockRejectedValueOnce(new Error('backend restarting'));
		api.checkServe.mockResolvedValue({ running: true, profile: 'ling3', ready: false });
		const { onServed } = show();
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_POLL_MS * 3);
		});
		expect(onServed).not.toHaveBeenCalled();
		expect(screen.getByText(/Loading Ling 3/)).toBeVisible();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS);
		});
		expect(await screen.findByText(/did not finish loading in 15 minutes/)).toBeVisible();
	});

	it('says the app stopped answering when every check fails until the limit', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		api.checkServe.mockRejectedValue(new Error('connection refused'));
		show();
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS + LOAD_POLL_MS);
		});
		expect(await screen.findByText(/The app's server stopped answering while it loaded/)).toBeVisible();
		expect(screen.queryByText(/The server stopped while it loaded/)).toBeNull();
	});

	it('stops following a load once it is unmounted: no switch, no toast, no onDone', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const { onServed, onDone, view } = show();
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		await waitFor(() => expect(api.switchServe).toHaveBeenCalled());
		view.unmount();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_POLL_MS * 3);
		});
		expect(onServed).not.toHaveBeenCalled();
		expect(onDone).not.toHaveBeenCalled();
		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
	});

	it('says the connection does not list it when it loads but stays unserved', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		api.getModels.mockResolvedValue([CODER, LING]);
		const { onServed } = show();
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_POLL_MS);
		});
		expect(await screen.findByText(/the local connection does not list it/)).toBeVisible();
		expect(onServed).not.toHaveBeenCalled();
	});

	it('finishes a load after it is closed: the chat still switches, and a toast says so', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const { onServed, onDone, view } = show();
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		view.rerender(
			providers(
				<ServeModelDialog model={LING} open={false} onOpenChange={vi.fn()} onServed={onServed} onDone={onDone} />
			)
		);
		expect(onDone).not.toHaveBeenCalled();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_POLL_MS);
		});
		await waitFor(() => expect(onServed).toHaveBeenCalledWith('ling3-chat'));
		expect(toast.success).toHaveBeenCalledWith('Now serving Ling 3');
		expect(onDone).toHaveBeenCalled();
	});

	it('reports a failure after it is closed as a toast', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		api.checkServe.mockResolvedValue({ running: false });
		const { onDone, view } = show();
		fireEvent.click(await screen.findByRole('button', { name: 'Serve now' }));
		view.rerender(
			providers(
				<ServeModelDialog model={LING} open={false} onOpenChange={vi.fn()} onServed={vi.fn()} onDone={onDone} />
			)
		);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(LOAD_POLL_MS);
		});
		await waitFor(() => expect(toast.error).toHaveBeenCalled());
		expect(toast.error.mock.calls[0][0]).toBe(
			'Ling 3 could not be served. The server stopped while it loaded. Its log is on the Server page.'
		);
		expect(onDone).toHaveBeenCalled();
	});
});
