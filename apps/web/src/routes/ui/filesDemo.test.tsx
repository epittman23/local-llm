import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { FilesTabDemo } from './filesDemo';

afterEach(cleanup);

describe('FilesTabDemo', () => {
	it('shows the tree with a folder open, and the loading, empty, busy and no-sandbox states', () => {
		render(
			<TooltipProvider>
				<FilesTabDemo />
			</TooltipProvider>
		);
		const data = screen.getByRole('button', { name: 'data' });
		expect(data).toHaveAttribute('aria-expanded', 'true');
		expect(screen.getByRole('button', { name: 'survey.csv CSV · 178 kB' })).toBeInTheDocument();
		expect(screen.getByTestId('workspace-more')).toBeInTheDocument();
		expect(
			screen.getByText('Opening the workspace. A stopped workspace starts first, which can take a few seconds.')
		).toBeInTheDocument();
		expect(screen.getByText('The workspace is empty')).toBeInTheDocument();
		expect(screen.getByText('The agent is using the workspace')).toBeInTheDocument();
		expect(screen.getByText("The sandbox couldn't open the workspace")).toBeInTheDocument();
		fireEvent.click(data);
		expect(data).toHaveAttribute('aria-expanded', 'false');
		fireEvent.click(screen.getByRole('button', { name: 'outputs' }));
		expect(screen.getByTestId('folder-loading')).toBeInTheDocument();
	});
});
