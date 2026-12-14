import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { exportSkills, getSkillItems } from '@/lib/apis/skills';
import { useAuthStore } from '@/lib/stores/authStore';
import { useWorkspaceStore } from '@/lib/stores/workspaceStore';
import { usePageTitleStore } from '@/lib/ui/pageTitle';
import { SkillsPage, toastLeftOutFiles } from './SkillsPage';

vi.mock('@/lib/apis/users', () => ({ searchUsers: vi.fn(async () => ({ total: 2 })) }));
vi.mock('file-saver', () => ({ default: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/apis/skills', async (original) => ({
	...(await original<object>()),
	getSkillItems: vi.fn(),
	exportSkills: vi.fn()
}));

describe('SkillsPage', () => {
	it('shows a failed load in place of the list, with no toast, and names the tab (STA-4)', async () => {
		vi.mocked(getSkillItems).mockRejectedValue('Database is locked');
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<TooltipProvider>
					<RouterProvider router={createMemoryRouter([{ path: '/', element: <SkillsPage /> }])} />
				</TooltipProvider>
			</QueryClientProvider>
		);

		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load skills");
		expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
		expect(toast.error).not.toHaveBeenCalled();
		expect(usePageTitleStore.getState().dynamic).toBe('Skills');

		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(vi.mocked(getSkillItems).mock.calls.length).toBeGreaterThan(1);
	});

	const renderRows = () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const router = createMemoryRouter(
			[
				{ path: '/workspace/skills', element: <SkillsPage /> },
				{ path: '*', element: <p>Elsewhere</p> }
			],
			{ initialEntries: ['/workspace/skills'] }
		);
		render(
			<QueryClientProvider client={client}>
				<TooltipProvider>
					<RouterProvider router={router} />
				</TooltipProvider>
			</QueryClientProvider>
		);
		return router;
	};

	it('opens a skill from a row button that holds no other control (ACT-7)', async () => {
		vi.mocked(getSkillItems).mockResolvedValue({
			items: [
				{
					id: 'tidy-data',
					name: 'Tidy data',
					description: 'One observation per row',
					is_active: true,
					write_access: true,
					created_at: 1_700_000_000,
					updated_at: 1_700_000_000,
					user: { name: 'Sam Rivera', email: 'sam@example.invalid' }
				}
			],
			total: 1
		} as never);
		const router = renderRows();
		await screen.findByText('Tidy data');

		const rows = document.querySelectorAll('[data-slot="row-button"]');
		expect(rows).toHaveLength(1);
		expect(rows[0].querySelector('button, a, input, [role="switch"], [tabindex]')).toBeNull();
		expect(document.querySelector('div[role="button"]')).toBeNull();
		const controls = [...(rows[0].parentElement as HTMLElement).querySelectorAll('button, [role="switch"]')];
		expect(controls[0]).toBe(rows[0]);
		expect(controls.length).toBeGreaterThan(1);

		fireEvent.click(rows[0]);
		await waitFor(() => expect(router.state.location.pathname).toBe('/workspace/skills/edit'));
		expect(router.state.location.search).toBe('?id=tidy-data');
	});
});

describe('the JSON export note', () => {
	it('says how many files were left out and points to Download as zip', () => {
		toastLeftOutFiles([{ file_count: 3 }, { file_count: 0 }, { file_count: 1 }]);
		expect(toast.info).toHaveBeenCalledWith('4 files in 2 skills left out of the JSON.', {
			description: expect.stringContaining('Download as zip')
		});
	});

	it('says nothing when every skill is SKILL.md only', () => {
		vi.mocked(toast.info).mockClear();
		toastLeftOutFiles([{ file_count: 0 }, {}]);
		expect(toast.info).not.toHaveBeenCalled();
	});

	it('is shown by the Export JSON action, and Upload skill sits beside Import JSON', async () => {
		useAuthStore.setState({ token: 't', user: { id: 'u', role: 'admin' } } as never);
		vi.mocked(getSkillItems).mockResolvedValue({ items: [], total: 0 } as never);
		vi.mocked(exportSkills).mockResolvedValue([{ id: 'a', file_count: 2 }] as never);
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<TooltipProvider>
					<RouterProvider router={createMemoryRouter([{ path: '/', element: <SkillsPage /> }])} />
				</TooltipProvider>
			</QueryClientProvider>
		);
		await waitFor(() => expect(useWorkspaceStore.getState().actions.length).toBeGreaterThan(0));
		const ids = useWorkspaceStore.getState().actions.map((a) => a.id);
		expect(ids.indexOf('skills-upload')).toBe(ids.indexOf('skills-import') + 1);
		await useWorkspaceStore
			.getState()
			.actions.find((a) => a.id === 'skills-export')
			?.onClick?.();
		expect(toast.info).toHaveBeenCalledWith('2 files in 1 skill left out of the JSON.', expect.anything());
	});
});
