import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/apis/benchmarks';
import * as profilesApi from '@/lib/apis/benchmarks/profiles';
import { useAuthStore } from '@/lib/stores/authStore';
import { ChatModelPanel, overrideProblem, uptime } from './ChatModelPanel';
import { serveLink } from './resultLinks';

// Every API helper is mocked: nothing here reaches a server or starts one.
vi.mock('@/lib/apis/benchmarks', async (importOriginal) => {
	const real = await importOriginal<typeof import('@/lib/apis/benchmarks')>();
	return {
		...real,
		getServeProfile: vi.fn(),
		checkServe: vi.fn(),
		startServe: vi.fn(),
		stopServe: vi.fn(),
		streamServe: vi.fn(),
		getLive: vi.fn(),
		getLiveStatus: vi.fn(),
		getRecentSweeps: vi.fn(),
		getPrescreenSweeps: vi.fn(),
		getTestsStatus: vi.fn(),
		getRetrievalStatus: vi.fn(),
		previewServe: vi.fn(),
		previewSwitch: vi.fn(),
		switchServe: vi.fn()
	};
});
vi.mock('@/lib/apis/benchmarks/profiles', async (importOriginal) => {
	const real = await importOriginal<typeof import('@/lib/apis/benchmarks/profiles')>();
	return { ...real, listProfiles: vi.fn(), getProfile: vi.fn() };
});

const version = (over: Record<string, unknown> = {}) => ({
	version_id: 1,
	profile_id: 1,
	version: 2,
	created_at: 1794700000,
	created_by: null,
	note: null,
	arch: 'dense',
	alias: 'qwen3.8-27b',
	model_path: '{LLAMA_MODELS}/Qwen3.8-27B.gguf',
	ctx: 16384,
	threads: 12,
	ngl: 20,
	moe: null,
	override_tensors: null,
	parallel: 1,
	cache_k: 'q8_0',
	cache_v: 'q8_0',
	batch: 512,
	ubatch: 512,
	spec: ['--spec-type', 'draft-mtp'],
	samplers: [],
	extra: [],
	reasoning_effort_default: 'medium',
	notes: 'ngl 20 is a placeholder until the sweep.',
	...over
});
const entry = (name: string, isDefault: boolean, over: Record<string, unknown> = {}) => ({
	profile: {
		profile_id: 1,
		name,
		display_name: `${name} display`,
		is_default: isDefault,
		created_at: 1,
		archived_at: null
	},
	version: version(over)
});

const stream = (lines: string[]) => {
	const body = `${lines.map((line) => `data: ${JSON.stringify({ line })}\n\n`).join('')}event: done\ndata: {}\n\n`;
	return [new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }), new AbortController()] as [
		Response,
		AbortController
	];
};

/** What /serve/check says of a server that is up. */
const up = (profile = 'qwen38', over: Record<string, unknown> = {}, served: Record<string, unknown> = {}) =>
	({
		running: true,
		ready: true,
		port: 8090,
		model: profile,
		profile,
		served: { version: 2, ctx: 8192, argv: ['llama-server', '-c', '8192'], used_by: null, ...served },
		ended: null,
		...over
	}) as never;
const openOverrides = async () => {
	const row = await screen.findByRole('button', { name: /^Overrides/ });
	if (row.getAttribute('aria-expanded') !== 'true') fireEvent.click(row);
};
const openRow = async (name: RegExp) => fireEvent.click(await screen.findByRole('button', { name }));

const renderPage = (url = '/server') => {
	const router = createMemoryRouter([{ path: '/server', element: <ChatModelPanel /> }], { initialEntries: [url] });
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	);
	return Object.assign(router, { client });
};

describe('ChatModelPanel', () => {
	beforeEach(() => {
		useAuthStore.setState({ token: 'test-token' });
		vi.mocked(profilesApi.listProfiles).mockResolvedValue([
			entry('qwen25c', false, { reasoning_effort_default: null, spec: [] }),
			entry('qwen38', true)
		] as never);
		vi.mocked(api.checkServe).mockResolvedValue({ running: false, port: 8090, profile: null } as never);
		vi.mocked(api.getServeProfile).mockResolvedValue({ weights_present: true } as never);
		vi.mocked(api.getLiveStatus).mockResolvedValue({ run: null } as never);
		vi.mocked(api.getRecentSweeps).mockResolvedValue({ running: false } as never);
		vi.mocked(api.getPrescreenSweeps).mockResolvedValue({ running: false } as never);
		vi.mocked(api.getTestsStatus).mockResolvedValue({ active: false, job: null } as never);
		vi.mocked(api.getRetrievalStatus).mockResolvedValue({ active: false, job: null });
		vi.mocked(api.previewServe).mockResolvedValue({
			profile: 'qwen38',
			version: 2,
			argv: ['llama-server', '-m', '/models/Qwen3.8-27B.gguf', '-ngl', '20'],
			config_id: 'c98ef02c',
			config_lines: [],
			warning: "dense model 'qwen38', partial offload (ngl=20)."
		});
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		useAuthStore.setState({ token: null });
	});

	it('names every select by its visible label (#987)', async () => {
		renderPage();
		expect(await screen.findByRole('combobox', { name: 'Profile' })).toBeTruthy();
		await openOverrides();
		expect(screen.getByRole('combobox', { name: 'Reasoning effort' })).toBeTruthy();
		expect(screen.getByRole('combobox', { name: 'Speculative decoding' })).toBeTruthy();
	});

	it('opens on the default profile with its values as placeholders, and says nothing is served (#976, #1051)', async () => {
		const router = renderPage();
		await waitFor(() =>
			expect(screen.getByRole('combobox', { name: 'Profile' }).textContent).toContain('qwen38 (default)')
		);
		expect(screen.getByText(/^Nothing is served/)).toBeInTheDocument();
		await openOverrides();
		const ngl = screen.getByRole('textbox', { name: /GPU layers/ });
		expect(ngl.getAttribute('placeholder')).toBe('20');
		expect(screen.getByText('The profile uses 20.')).toBeInTheDocument();
		await openRow(/^Profile details/);
		await openRow(/^Notes/);
		expect(await screen.findByText('ngl 20 is a placeholder until the sweep.')).toBeInTheDocument();
		await waitFor(() => expect(router.state.location.search).toBe('?profile=qwen38'));
	});

	it('shows the launch preview with the config_id it would record (B-D5)', async () => {
		renderPage();
		expect(await screen.findByText('c98ef02c')).toBeInTheDocument();
		await openRow(/^Command/);
		expect(screen.getByText(/llama-server -m \/models\/Qwen3.8-27B.gguf -ngl 20/)).toBeInTheDocument();
		expect(screen.getByText(/partial offload/)).toBeInTheDocument();
		expect(api.previewServe).toHaveBeenLastCalledWith('test-token', { profile: 'qwen38' });
	});

	it('says why the preview would be refused', async () => {
		vi.mocked(api.previewServe).mockRejectedValue('--parallel does not belong in a speculative override');
		renderPage();
		expect(await screen.findByText(/These settings would be refused/)).toBeInTheDocument();
	});

	it('prefills the form from the address and never starts anything (NAV-1)', async () => {
		renderPage('/server?profile=qwen25c&ngl=18&ctx=8192');
		await waitFor(() => expect(screen.getByRole('combobox', { name: 'Profile' }).textContent).toContain('qwen25c'));
		expect((screen.getByRole('textbox', { name: /GPU layers/ }) as HTMLInputElement).value).toBe('18');
		expect((screen.getByRole('textbox', { name: /Context/ }) as HTMLInputElement).value).toBe('8192');
		// qwen25c thinks not and has no speculative flags: both selects say so and are off.
		expect(screen.getByText('This model has no thinking budget to set.')).toBeInTheDocument();
		expect(screen.getByRole('combobox', { name: 'Reasoning effort' })).toBeDisabled();
		await waitFor(() =>
			expect(api.previewServe).toHaveBeenLastCalledWith('test-token', { profile: 'qwen25c', ngl: 18, ctx: 8192 })
		);
		expect(api.startServe).not.toHaveBeenCalled();
	});

	it("takes a Tune winner's speculative flags from its Serve link as a one-off override", async () => {
		const flags = '--spec-type draft-mtp --spec-draft-n-max 3';
		const link = serveLink('qwen38', { LLAMA_NGL: 22, LLAMA_SPEC: flags }) ?? '';
		const router = renderPage(link);
		await waitFor(() =>
			expect(api.previewServe).toHaveBeenLastCalledWith('test-token', { profile: 'qwen38', ngl: 22, spec: flags })
		);
		const select = screen.getByRole('combobox', { name: 'Speculative decoding' });
		expect(select.textContent).toBe(flags);
		expect(screen.getByText('From the link: these flags replace the profile’s for this run.')).toBeInTheDocument();
		// The address keeps the flags, so a reload serves the same winner.
		expect(new URLSearchParams(router.state.location.search).get('spec')).toBe(flags);
		expect(api.startServe).not.toHaveBeenCalled();
	});

	it('sends link flags even on a profile with none of its own, and Off only where there are flags to drop', async () => {
		renderPage('/server?profile=qwen25c&spec=--spec-type+ngram');
		await waitFor(() =>
			expect(api.previewServe).toHaveBeenLastCalledWith('test-token', { profile: 'qwen25c', spec: '--spec-type ngram' })
		);
		expect(screen.getByRole('combobox', { name: 'Speculative decoding' })).not.toBeDisabled();
	});

	it('never takes flags other than speculative ones from a link, and names them instead', async () => {
		const router = renderPage('/server?profile=qwen38&spec=--host+0.0.0.0');
		await waitFor(() => expect(api.previewServe).toHaveBeenLastCalledWith('test-token', { profile: 'qwen38' }));
		await openOverrides();
		const select = screen.getByRole('combobox', { name: 'Speculative decoding' });
		expect(select.textContent).toBe('Default (the profile’s flags)');
		expect(screen.getByText('Not taken from the link')).toBeInTheDocument();
		expect(screen.getByText('--host 0.0.0.0')).toBeInTheDocument();
		expect(screen.queryByText(/From the link/)).toBeNull();
		fireEvent.keyDown(select, { key: 'Enter' });
		expect(screen.queryByRole('option', { name: '--host 0.0.0.0' })).toBeNull();
		fireEvent.keyDown(screen.getByRole('option', { name: 'Off' }), { key: 'Escape' });
		expect(router.state.location.search).not.toContain('spec=');
		for (const call of vi.mocked(api.previewServe).mock.calls) expect(call[1]).not.toHaveProperty('spec');
		vi.mocked(api.startServe).mockResolvedValue({ started: true, warning: null } as never);
		vi.mocked(api.streamServe).mockResolvedValue(stream([]));
		fireEvent.click(screen.getByRole('button', { name: /^Serve (qwen38|qwen25c)$/ }));
		await waitFor(() => expect(api.startServe).toHaveBeenCalledWith('test-token', { profile: 'qwen38' }));
	});

	it("drops a link's flags on another profile, and takes them back on the link's own", async () => {
		const flags = '--spec-type draft-mtp --spec-draft-n-max 3';
		const router = renderPage(`/server?profile=qwen38&spec=${encodeURIComponent(flags)}`);
		await waitFor(() =>
			expect(api.previewServe).toHaveBeenLastCalledWith('test-token', { profile: 'qwen38', spec: flags })
		);
		const pick = async (name: RegExp) => {
			const picker = screen.getByRole('combobox', { name: 'Profile' });
			await waitFor(() => expect(picker).not.toBeDisabled());
			fireEvent.keyDown(picker, { key: 'Enter' });
			fireEvent.click(await screen.findByRole('option', { name }));
		};
		await pick(/^qwen25c/);
		await waitFor(() => expect(api.previewServe).toHaveBeenLastCalledWith('test-token', { profile: 'qwen25c' }));
		expect(screen.getByRole('combobox', { name: 'Speculative decoding' }).textContent).toBe('Default (off)');
		expect(screen.queryByText(/From the link/)).toBeNull();
		expect(router.state.location.search).not.toContain('spec=');
		await pick(/^qwen38/);
		await waitFor(() =>
			expect(api.previewServe).toHaveBeenLastCalledWith('test-token', { profile: 'qwen38', spec: flags })
		);
		expect(new URLSearchParams(router.state.location.search).get('spec')).toBe(flags);
	});

	it('checks an override when it is left, and Start sends nothing while one is wrong (FRM-2)', async () => {
		renderPage();
		await openOverrides();
		const ngl = await screen.findByRole('textbox', { name: /GPU layers/ });
		fireEvent.change(ngl, { target: { value: '-5' } });
		fireEvent.blur(ngl);
		expect(await screen.findByText('Enter a whole number of layers, 0 or more.')).toBeInTheDocument();
		expect(ngl.getAttribute('aria-invalid')).toBe('true');
		expect(screen.getByText('Correct the overrides to see what would run.')).toBeInTheDocument();
		const ctx = screen.getByRole('textbox', { name: /Context/ });
		fireEvent.change(ctx, { target: { value: '1.5' } });
		fireEvent.click(screen.getByRole('button', { name: /^Serve (qwen38|qwen25c)$/ }));
		expect(await screen.findByText('Enter a whole number of tokens, 1 or more.')).toBeInTheDocument();
		expect(api.startServe).not.toHaveBeenCalled();
	});

	it('follows no log while nothing is served', async () => {
		renderPage();
		await screen.findByText('c98ef02c');
		expect(screen.queryByRole('button', { name: /^Server log/ })).toBeNull();
		expect(api.streamServe).not.toHaveBeenCalled();
	});

	it('shows the facts of the running server, command, endpoint and log in place of the form (#972, #976)', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up());
		vi.mocked(api.getLive).mockResolvedValue({
			run: { run_id: 3, config_id: 'bd04a851', started_at: Math.floor(Date.now() / 1000) - 3700 }
		} as never);
		vi.mocked(api.streamServe).mockResolvedValue(
			stream(['llama_model_loader: loaded', 'srv load_model: W slot context exceeds', 'main: starting the main loop'])
		);
		renderPage();
		expect(await screen.findByText('qwen38 v2')).toBeInTheDocument();
		expect(screen.getByText('Serving')).toBeInTheDocument();
		// Its own context, not the 16,384 its profile has now.
		expect(screen.getByText('8,192 tokens')).toBeInTheDocument();
		expect(screen.getByText('No test right now')).toBeInTheDocument();
		expect(await screen.findByText('bd04a851')).toBeInTheDocument();
		expect(screen.getByText('1 h 01 min')).toBeInTheDocument();
		await openRow(/^Command and endpoint/);
		expect(screen.getByText('llama-server -c 8192')).toBeInTheDocument();
		expect(screen.getByText('http://127.0.0.1:8090/v1')).toBeInTheDocument();
		await openRow(/^Server log/);
		expect(screen.queryByRole('combobox', { name: 'Profile' })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Overrides/ })).toBeNull();
		expect(screen.getByText('srv load_model: W slot context exceeds').className).toContain('text-warning');
		expect(screen.queryByRole('button', { name: /^Serve (qwen38|qwen25c)$/ })).toBeNull();
		expect(api.previewServe).not.toHaveBeenCalled();
	});

	it('reads Loading, with the log open, until the server takes requests', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up('qwen38', { ready: false }));
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockResolvedValue(stream(['load_tensors: offloading 20 layers']));
		renderPage();
		expect(await screen.findByText('Loading')).toBeInTheDocument();
		expect(screen.getByText('Not recorded')).toBeInTheDocument();
		expect(await screen.findByText('load_tensors: offloading 20 layers')).toBeInTheDocument();
	});

	it('says when the server cannot be checked, with a way to try again (STA-4)', async () => {
		vi.mocked(api.checkServe).mockRejectedValue('database unavailable');
		renderPage();
		expect(await screen.findByText("Couldn't check the server")).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
	});

	it('warns when the weights file is missing', async () => {
		vi.mocked(api.getServeProfile).mockResolvedValue({
			weights_present: false,
			model: '/models/missing.gguf'
		} as never);
		renderPage();
		expect(await screen.findByText('Weights file not found')).toBeInTheDocument();
		expect(screen.getByText('/models/missing.gguf')).toBeInTheDocument();
	});

	it('shows the server refusal beside Start when Start fails (FBK-1)', async () => {
		vi.mocked(api.startServe).mockRejectedValue({ detail: 'a model is already being served' });
		renderPage();
		await screen.findByText('c98ef02c');
		fireEvent.click(screen.getByRole('button', { name: /^Serve (qwen38|qwen25c)$/ }));
		expect(await screen.findByText(/Couldn't start the model: a model is already being served/)).toBeInTheDocument();
		expect(api.startServe).toHaveBeenCalledWith('test-token', { profile: 'qwen38' });
	});

	it('starts the log stream after a successful Start', async () => {
		vi.mocked(api.startServe).mockImplementation(async () => {
			vi.mocked(api.checkServe).mockResolvedValue(up('qwen38', { ready: false }));
			return { started: true };
		});
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockResolvedValue(stream(['hello from llama-server']));
		renderPage();
		await screen.findByText('c98ef02c');
		fireEvent.click(screen.getByRole('button', { name: /^Serve (qwen38|qwen25c)$/ }));
		expect(await screen.findByText('hello from llama-server')).toBeInTheDocument();
		await waitFor(() => expect(api.streamServe).toHaveBeenCalledTimes(1));
	});

	it('stops a running server, and says so when Stop fails', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up());
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockResolvedValue(stream([]));
		vi.mocked(api.stopServe).mockRejectedValue('not running');
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Stop model' }));
		expect(await screen.findByText(/Couldn't stop the model: not running/)).toBeInTheDocument();
	});

	it('asks before Stop ends a test run, and names it to the server', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up('qwen38', {}, { used_by: 'run' }));
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockResolvedValue(stream([]));
		renderPage();
		expect((await screen.findByRole('link', { name: 'A test run' })).getAttribute('href')).toBe('/benchmarks/tests');
		fireEvent.click(screen.getByRole('button', { name: 'Stop model' }));
		const dialog = await screen.findByRole('alertdialog', { name: 'Stop qwen38?' });
		expect(dialog.textContent).toContain('This ends the test run it is answering.');
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Stop model' })).toHaveFocus());
		expect(api.stopServe).not.toHaveBeenCalled();

		vi.mocked(api.stopServe).mockImplementation(async () => {
			vi.mocked(api.checkServe).mockResolvedValue({ running: false, ready: false, port: 8090 } as never);
			return { stopped: true };
		});
		fireEvent.click(screen.getByRole('button', { name: 'Stop model' }));
		fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop model' }));
		// The button that was pressed is gone with the server, so focus goes to the one that took its place.
		await waitFor(() => expect(screen.getByRole('button', { name: /^Serve qwen38$/ })).toHaveFocus());
		expect(api.stopServe).toHaveBeenCalledWith('test-token', ['tests']);
	});

	it('stops at once when nothing is using the model', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up());
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockResolvedValue(stream([]));
		vi.mocked(api.stopServe).mockResolvedValue({ stopped: true });
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Stop model' }));
		await waitFor(() => expect(api.stopServe).toHaveBeenCalledWith('test-token', []));
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('explains a server that stopped on its own with the end of its log', async () => {
		vi.mocked(api.checkServe).mockResolvedValue({
			running: false,
			ready: false,
			port: 8090,
			profile: 'qwen38',
			served: null,
			ended: { profile: 'qwen38', log: ['error: unable to allocate CUDA0 buffer'] }
		} as never);
		renderPage();
		expect(await screen.findByText('qwen38 stopped on its own')).toBeInTheDocument();
		expect(screen.getByText('error: unable to allocate CUDA0 buffer').className).toContain('text-danger');
		await waitFor(() => expect(screen.getByRole('button', { name: /^Serve qwen38$/ })).toBeEnabled());
	});

	it('holds Serve while a search has the machine, and says which', async () => {
		vi.mocked(api.getRecentSweeps).mockResolvedValue({ running: true, running_sweep: 's1' } as never);
		renderPage();
		expect(await screen.findByText('Tune sweep running')).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Open it' }).getAttribute('href')).toBe('/benchmarks/tune?sweep=s1');
		expect(screen.getByRole('button', { name: /^Serve/ })).toBeDisabled();
	});

	it('moves focus from Serve to Stop, and folds the log once the model has loaded', async () => {
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockResolvedValue(stream([]));
		vi.mocked(api.startServe).mockImplementation(async () => {
			vi.mocked(api.checkServe).mockResolvedValue(up('qwen38', { ready: false }));
			return { started: true };
		});
		const router = renderPage();
		const serve = await screen.findByRole('button', { name: /^Serve qwen38$/ });
		await waitFor(() => expect(serve).toBeEnabled());
		fireEvent.click(serve);
		await waitFor(() => expect(screen.getByRole('button', { name: 'Stop model' })).toHaveFocus());
		const log = screen.getByRole('button', { name: /^Server log/ });
		expect(log).toHaveAttribute('aria-expanded', 'true');
		vi.mocked(api.checkServe).mockResolvedValue(up());
		await act(() => router.client.refetchQueries({ queryKey: ['serve-check'] }));
		expect(log).toHaveAttribute('aria-expanded', 'false');
	});

	it('gives the focus to the profile after Stop when a retrieval run holds Serve', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up());
		vi.mocked(api.getRetrievalStatus).mockResolvedValue({ active: true, job: null });
		vi.mocked(api.streamServe).mockResolvedValue(stream([]));
		vi.mocked(api.stopServe).mockImplementation(async () => {
			vi.mocked(api.checkServe).mockResolvedValue({ running: false, ready: false, port: 8090 } as never);
			return { stopped: true };
		});
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Stop model' }));
		await waitFor(() => expect(screen.getByRole('button', { name: /^Serve/ })).toBeDisabled());
		await waitFor(() => expect(screen.getByRole('combobox', { name: 'Profile' })).toHaveFocus());
	});

	it('keeps the focus through a switch whose old server was seen gone', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up());
		vi.mocked(api.streamServe).mockImplementation(async () => stream([]));
		vi.mocked(api.previewSwitch).mockResolvedValue({
			current: { profile: 'qwen38', model: 'qwen38' },
			jobs: [],
			blocked: null
		});
		let finish = () => {};
		vi.mocked(api.switchServe).mockImplementation(
			() =>
				new Promise((resolve) => {
					finish = () => resolve({ started: true } as never);
				})
		);
		const router = renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Switch profile' }));
		fireEvent.keyDown(screen.getByRole('combobox', { name: 'Serve instead' }), { key: 'Enter' });
		fireEvent.click(await screen.findByRole('option'));
		await screen.findByText(/Serving it stops/);
		fireEvent.click(screen.getByRole('button', { name: 'Switch profile' }));
		await waitFor(() => expect(api.switchServe).toHaveBeenCalled());
		// A poll between the two servers finds none, so the page shows the start view behind the dialog.
		vi.mocked(api.checkServe).mockResolvedValue({ running: false, port: 8090, profile: null } as never);
		await act(() => router.client.refetchQueries({ queryKey: ['serve-check'] }));
		await act(async () => finish());
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		vi.mocked(api.checkServe).mockResolvedValue(up('qwen25c'));
		await act(() => router.client.refetchQueries({ queryKey: ['serve-check'] }));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Stop model' })).toHaveFocus());
	});

	it('names a profile a link asks for that does not exist, and holds Serve', async () => {
		renderPage('/server?profile=gone');
		expect(await screen.findByText(/There is no profile called gone/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Serve gone' })).toBeDisabled();
	});

	it("says a link's start waits while another model is served", async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up('qwen25c'));
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockResolvedValue(stream([]));
		renderPage('/server?profile=qwen38&ngl=22');
		expect(await screen.findByText(/The address fills in a start of qwen38 with overrides/)).toBeInTheDocument();
	});

	it('switches to another profile: the new server is asked for, and the log starts again', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up());
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockImplementation(async () => stream(['old server']));
		vi.mocked(api.previewSwitch).mockResolvedValue({
			current: { profile: 'qwen38', model: 'qwen3.8-27b' },
			jobs: [],
			blocked: null
		});
		vi.mocked(api.switchServe).mockResolvedValue({ started: true });
		const router = renderPage('/server?profile=qwen38&ctx=8192&spec=off');
		await openRow(/^Server log/);
		expect(await screen.findByText('old server')).toBeInTheDocument();
		expect(router.state.location.search).toContain('ctx=8192');
		fireEvent.click(screen.getByRole('button', { name: 'Switch profile' }));
		fireEvent.keyDown(screen.getByRole('combobox', { name: 'Serve instead' }), { key: 'Enter' });
		// The running profile is not one to switch to.
		expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['qwen25c · qwen25c display']);
		fireEvent.click(screen.getByRole('option'));
		await screen.findByText(/Serving it stops qwen3.8-27b/);

		vi.mocked(api.checkServe).mockResolvedValue(up('qwen25c', {}, { ctx: 16384 }));
		vi.mocked(api.streamServe).mockImplementation(async () => stream(['new server']));
		fireEvent.click(screen.getByRole('button', { name: 'Switch profile' }));
		expect(await screen.findByText('qwen25c v2')).toBeInTheDocument();
		expect(await screen.findByText('new server')).toBeInTheDocument();
		expect(screen.queryByText('old server')).toBeNull();
		expect(api.switchServe).toHaveBeenCalledWith('test-token', 'qwen25c', []);
		// It runs with its profile's own settings, so the last one's overrides are gone from the address, and so from the next start.
		expect(router.state.location.search).toBe('?profile=qwen25c');
	});

	it('asks again what is served when a switch fails: the old server may be gone', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up());
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockImplementation(async () => stream([]));
		vi.mocked(api.previewSwitch).mockResolvedValue({
			current: { profile: 'qwen38', model: 'qwen3.8-27b' },
			jobs: [],
			blocked: null
		});
		vi.mocked(api.switchServe).mockRejectedValue('the previous model was stopped, but the new one did not start');
		renderPage();
		fireEvent.click(await screen.findByRole('button', { name: 'Switch profile' }));
		fireEvent.keyDown(screen.getByRole('combobox', { name: 'Serve instead' }), { key: 'Enter' });
		fireEvent.click(await screen.findByRole('option'));
		await screen.findByText(/Serving it stops/);
		vi.mocked(api.checkServe).mockResolvedValue({ running: false, port: 8090, profile: null } as never);
		fireEvent.click(screen.getByRole('button', { name: 'Switch profile' }));
		expect(await screen.findByText(/did not finish: the previous model was stopped/)).toBeInTheDocument();
		expect(await screen.findByText(/^Nothing is served/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(screen.getByRole('combobox', { name: 'Profile' })).toHaveFocus());
	});

	it('keeps Stop when a later status check fails while a model is served', async () => {
		vi.mocked(api.checkServe).mockResolvedValue(up());
		vi.mocked(api.getLive).mockResolvedValue({ run: null } as never);
		vi.mocked(api.streamServe).mockImplementation(async () => stream([]));
		const router = renderPage();
		await screen.findByText('qwen38 v2');
		vi.mocked(api.checkServe).mockRejectedValue('no connection');
		await act(() => router.client.refetchQueries({ queryKey: ['serve-check'] }));
		expect(await screen.findByText("Couldn't check the server")).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Stop model' })).toBeEnabled();
	});

	describe('at phone width', () => {
		beforeEach(() =>
			vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
		);
		afterEach(() => vi.unstubAllGlobals());

		it('folds the details and overrides away, and Serve comes before the command', async () => {
			renderPage();
			expect(await screen.findByRole('button', { name: /^Serve qwen38$/ })).toBeEnabled();
			const config = await screen.findByText('c98ef02c');
			expect(screen.getByRole('button', { name: /^Profile details/ })).toHaveAttribute('aria-expanded', 'false');
			expect(screen.queryByRole('textbox', { name: /GPU layers/ })).toBeNull();
			const start = screen.getByRole('button', { name: /^Serve (qwen38|qwen25c)$/ });
			expect(start.compareDocumentPosition(config) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		});

		it("shows a link's overrides at once, counted, and Start opens them again at a wrong one", async () => {
			renderPage('/server?profile=qwen38&ngl=many&ctx=8192');
			const overrides = await screen.findByRole('button', { name: /^Overrides .*2 set/ });
			expect(overrides).toHaveAttribute('aria-expanded', 'true');
			fireEvent.click(overrides);
			expect(overrides).toHaveAttribute('aria-expanded', 'false');
			fireEvent.click(screen.getByRole('button', { name: /^Serve (qwen38|qwen25c)$/ }));
			await waitFor(() => expect(screen.getByRole('textbox', { name: /GPU layers/ })).toHaveFocus());
			expect(screen.getByText('Enter a whole number of layers, 0 or more.')).toBeInTheDocument();
			expect(api.startServe).not.toHaveBeenCalled();
		});
	});

	it('opens Manage profiles from an edit link, and takes the link off when it closes (B-D8)', async () => {
		vi.mocked(profilesApi.getProfile).mockResolvedValue(entry('qwen38', true) as never);
		const router = renderPage('/server?edit=qwen38&def.ngl=22');
		expect(await screen.findByRole('heading', { name: 'New version of qwen38' })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		// The prefill is unsaved work: closing asks first, and the link stays until it is discarded (FRM-3, OVL-2).
		expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
		expect(router.state.location.search).toContain('edit=qwen38');
		fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
		await waitFor(() => expect(screen.queryByText('Discard changes?')).toBeNull());
		expect((screen.getByRole('textbox', { name: 'GPU layers' }) as HTMLInputElement).value).toBe('22');
		// Escape on the dialog and Cancel ask first too (item 12 names both).
		fireEvent.keyDown(screen.getByRole('dialog', { name: 'New version of qwen38' }), { key: 'Escape' });
		expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
		expect(router.state.location.search).toContain('edit=qwen38');
		fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
		await waitFor(() => expect(screen.queryByText('Discard changes?')).toBeNull());
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
		expect(router.state.location.search).toContain('edit=qwen38');
		// Cancel goes back to the list; the link comes off when the dialog closes.
		fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
		expect(await screen.findByRole('heading', { name: 'Manage profiles' })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		await waitFor(() => expect(router.state.location.search).not.toContain('edit='));
	});
});

describe('overrideProblem and uptime', () => {
	it('accepts empty and whole numbers in range, and says how to put the rest right', () => {
		expect(overrideProblem('ngl', '')).toBeUndefined();
		expect(overrideProblem('ngl', '0')).toBeUndefined();
		expect(overrideProblem('ctx', '0')).toBe('Enter a whole number of tokens, 1 or more.');
		expect(overrideProblem('threads', 'x')).toBe('Enter a whole number of threads, 1 or more.');
		expect(overrideProblem('parallel', '2')).toBeUndefined();
	});

	it('reads with units', () => {
		expect(uptime(35)).toBe('35 s');
		expect(uptime(240)).toBe('4 min');
		expect(uptime(3960)).toBe('1 h 06 min');
		expect(uptime(-3)).toBe('0 s');
	});
});
