// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

/** Mermaid is set up once per page load, so each test loads the component afresh. */
const draw = async () => {
	const { CodeBlock } = await import('./CodeBlock');
	return render(<CodeBlock id="b1" lang="mermaid" code="flowchart TD" complete />);
};

beforeEach(() => {
	vi.resetModules();
	mermaid.render.mockResolvedValue({ svg: '<svg data-testid="diagram"></svg>' });
});
afterEach(() => {
	document.documentElement.classList.remove('dark');
	vi.clearAllMocks();
});

it.each([
	['dark', 'classic-dark'],
	['light', 'classic']
])('draws a diagram in %s with the %s theme, in strict mode', async (page, theme) => {
	document.documentElement.classList.toggle('dark', page === 'dark');
	await draw();
	expect(await screen.findByTestId('diagram')).toBeTruthy();
	expect(mermaid.initialize).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ theme, securityLevel: 'strict', startOnLoad: false })
	);
});

it('says why a diagram could not be drawn', async () => {
	mermaid.render.mockRejectedValue(new Error('bad arrow'));
	await draw();
	expect(await screen.findByText('Failed to render diagram: bad arrow')).toBeTruthy();
});
