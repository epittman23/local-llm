// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ComponentProps, useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getModelReasoning } from '@/lib/apis/models';
import { ComposerSheet } from './ComposerSheet';
import { useAttach } from './InputMenus';

vi.mock('@/lib/apis/models', () => ({
	getModelReasoning: vi.fn(async () => ({ known: true, levels: ['low', 'high'] }))
}));
vi.mock('@/lib/apis/knowledge', () => ({
	searchKnowledgeBases: vi.fn(async () => ({ items: [{ id: 'kb1', name: 'Handbook' }] })),
	searchKnowledgeFiles: vi.fn(async () => ({ items: [] }))
}));
vi.mock('@/lib/stores/authStore', () => ({
	useAuthStore: (sel: (s: unknown) => unknown) => sel({ token: 't', user: { id: 'u1' } })
}));
vi.stubGlobal(
	'ResizeObserver',
	class {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
);
afterEach(cleanup);

type Props = ComponentProps<typeof ComposerSheet>;
const onItem = vi.fn();

function Composer({ effort, allowed }: { effort?: string; allowed?: Partial<Props['allowed']> }) {
	const may = { canUpload: true, canWeb: true, notesEnabled: false, ...allowed };
	const attach = useAttach({ ...may, onFiles: vi.fn(), onWeb: vi.fn(), onItem });
	const [toggles, onToggles] = useState({ webSearch: true, imageGeneration: false, codeInterpreter: false });
	const [toolIds, onToolIds] = useState<string[]>([]);
	const [value, onChange] = useState<string | undefined>(effort);
	return (
		<>
			{attach.elements}
			<ComposerSheet
				attach={attach}
				allowed={may}
				tools={{
					tools: [{ id: 'calc', name: 'Calculator' }],
					toolIds,
					onToolIds,
					buttons: { webSearch: true, imageGeneration: false, codeInterpreter: true },
					toggles,
					onToggles,
					defaults: {
						toolIds: [],
						toggles: { webSearch: true, imageGeneration: false, codeInterpreter: false }
					}
				}}
				effort={{ models: [{ id: 'm', name: 'M' }], value, onChange }}
			/>
		</>
	);
}
const show = (props: ComponentProps<typeof Composer> = {}) =>
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<MemoryRouter>
				<TooltipProvider>
					<Composer {...props} />
				</TooltipProvider>
			</MemoryRouter>
		</QueryClientProvider>
	);
const plus = () => screen.getByRole('button', { name: /^Add to message/, hidden: true });
const open = () => {
	fireEvent.click(plus());
	return within(screen.getByRole('dialog', { name: 'Add to message' }));
};

describe('ComposerSheet', () => {
	it('counts what differs from the default, in its badge and its name, and switches it in the sheet', async () => {
		show();
		expect(plus()).toHaveAccessibleName('Add to message');
		expect(plus()).toHaveTextContent('');
		const sheet = open();
		// Only what the model and the server offer.
		expect(sheet.getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual([
			'Web search',
			'Code interpreter'
		]);
		fireEvent.click(sheet.getByRole('switch', { name: 'Code interpreter' }));
		expect(plus()).toHaveAccessibleName('Add to message, 1 changed from the default');
		fireEvent.keyDown(sheet.getByRole('button', { name: 'Tools: none on' }), { key: 'Enter' });
		fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Calculator' }));
		expect(plus()).toHaveAccessibleName('Add to message, 2 changed from the default');
	});

	it('closes itself for what opens elsewhere, and disables what is not allowed', async () => {
		show({ allowed: { canWeb: false } });
		const sheet = open();
		expect(sheet.queryByRole('button', { name: 'Camera' })).toBeNull();
		expect(sheet.getByRole('button', { name: 'Files' })).toBeEnabled();
		expect(sheet.getByRole('button', { name: 'Web page' })).toBeDisabled();
		fireEvent.keyDown(sheet.getByRole('button', { name: 'Library' }), { key: 'Enter' });
		fireEvent.click(await screen.findByRole('menuitem', { name: /Attach knowledge/ }));
		fireEvent.click(await screen.findByRole('option', { name: /Handbook/ }));
		expect(onItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'kb1', type: 'collection' }));
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add to message' })).toBeNull());
	});

	it('opens the Web page dialog once the sheet has closed, and gives + the focus back after it (NAV-4)', async () => {
		show();
		fireEvent.click(open().getByRole('button', { name: 'Web page' }));
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add to message' })).toBeNull());
		fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		await waitFor(() => expect(plus()).toHaveFocus());
	});

	it('opens the file chooser within the tap', () => {
		show();
		const chosen = vi.spyOn(screen.getByLabelText<HTMLInputElement>('Upload files'), 'click');
		fireEvent.click(open().getByRole('button', { name: 'Files' }));
		expect(chosen).toHaveBeenCalledTimes(1);
	});

	it('writes out the reasoning effort, and says on the button when the model does not offer it', async () => {
		show({ effort: 'max' });
		await waitFor(() => expect(getModelReasoning).toHaveBeenCalled());
		await waitFor(() => expect(plus()).toHaveAccessibleName(/reasoning effort Max is not offered$/));
		const row = open().getByRole('button', { name: /^Reasoning effort: Max, not offered for this model/ });
		fireEvent.keyDown(row, { key: 'Enter' });
		fireEvent.click(await screen.findByRole('menuitemradio', { name: 'High' }));
		await waitFor(() => expect(plus()).toHaveAccessibleName('Add to message'));
	});
});
