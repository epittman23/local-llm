import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ActionsSection, DataSection, FormsSection, NavigationSection, StatesSection, StatusBadge } from './components';

// The Forms demo's unsaved-changes guard blocks navigation, which needs a data router.
const inProvider = (node: React.ReactNode) => {
	const router = createMemoryRouter(
		[
			{ path: '/ui', element: <TooltipProvider>{node}</TooltipProvider> },
			{ path: '/elsewhere', element: <p>Elsewhere</p> }
		],
		{ initialEntries: ['/ui'] }
	);
	render(<RouterProvider router={router} />);
	return router;
};

describe('/ui components', () => {
	it.each([
		['success', 'Passed'],
		['warning', 'Throttled'],
		['danger', 'Failed']
	] as const)('shows the %s status as the shared Badge variant with an icon', (status, word) => {
		render(<StatusBadge status={status}>{word}</StatusBadge>);
		const badge = screen.getByText(word);
		expect(badge).toHaveAttribute('data-slot', 'badge');
		expect(badge).toHaveAttribute('data-variant', status);
		expect(badge.querySelector('svg[data-icon="inline-start"]')).not.toBeNull();
	});

	it('shows the neutral status as a secondary badge without an icon', () => {
		render(<StatusBadge status="neutral">Not run</StatusBadge>);
		const badge = screen.getByText('Not run');
		expect(badge).toHaveAttribute('data-variant', 'secondary');
		expect(badge.querySelector('svg')).toBeNull();
	});

	it('demonstrates the table as a named scrolling region (DAT-6)', () => {
		inProvider(<DataSection />);
		const region = screen.getByRole('region', { name: 'Runs' });
		expect(within(region).getByRole('table')).toBeInTheDocument();
	});

	it('demonstrates a long name in a field that grows to show all of it (FRM-4)', () => {
		inProvider(<FormsSection />);
		const field = screen.getByRole('textbox', { name: 'Tool name' });
		expect(field).toHaveAttribute('rows', '1');
		expect((field as HTMLTextAreaElement).value.length).toBeGreaterThan(140);
		expect(field.className).not.toMatch(/max-h-/);
		expect(screen.getByText(/wraps and grows to show the whole name, however long/)).toBeInTheDocument();
	});

	it('demonstrates a composite field: a bare shared Input in a box that draws the edge (FRM-4, A11Y-1)', () => {
		inProvider(<FormsSection />);
		const field = screen.getByLabelText('API key');
		expect(field).toHaveAttribute('data-slot', 'input-bare');
		expect(field).toHaveAttribute('type', 'password');
		expect(field.closest('[data-composite-field]')).not.toBeNull();
		fireEvent.change(field, { target: { value: 'demo-key-0002' } });
		expect(field).toHaveValue('demo-key-0002');
		fireEvent.click(screen.getByRole('button', { name: 'Make password visible in the user interface' }));
		expect(field).toHaveAttribute('type', 'text');
	});

	it('demonstrates the shared Slider with its number, a held one, and the shared colour field (FRM-4)', async () => {
		inProvider(<FormsSection />);
		const slider = screen.getByRole('slider', { name: 'Keyword weight slider' });
		const number = screen.getByRole('spinbutton', { name: 'Keyword weight' });
		fireEvent.keyDown(slider, { key: 'ArrowRight' });
		expect(number).toHaveValue(0.55);
		fireEvent.change(number, { target: { value: '0.2' } });
		expect(slider).toHaveAttribute('aria-valuenow', '0.2');
		fireEvent.change(number, { target: { value: '' } });
		expect(slider).toHaveAttribute('aria-valuenow', '0.2');
		await waitFor(() =>
			expect(screen.getByRole('slider', { name: 'Weight, while a save is held' })).toHaveAttribute('data-disabled')
		);
		const picker = screen.getByLabelText('Accent colour: pick a colour');
		expect(picker).toHaveAttribute('data-slot', 'colour-input');
		fireEvent.change(picker, { target: { value: '#00ff7f' } });
		expect(screen.getByRole('textbox', { name: 'Accent colour' })).toHaveValue('#00FF7F');
		fireEvent.change(screen.getByRole('textbox', { name: 'Accent colour' }), { target: { value: 'teal' } });
		expect(picker).toHaveValue('#000000');
	});

	it('demonstrates the shared Select at its compact height, and no native select (FRM-4)', () => {
		inProvider(<FormsSection />);
		const compact = screen.getByRole('combobox', { name: 'Shared Select, compact' });
		expect(compact.tagName).toBe('BUTTON');
		expect(compact).toHaveAttribute('data-size', 'sm');
		expect(screen.queryByRole('combobox', { name: 'Native select' })).toBeNull();
		expect(document.querySelector('select:not([aria-hidden="true"])')).toBeNull();
	});

	it('uses the shared save bar for the form that saves on request (FRM-3)', () => {
		inProvider(<FormsSection />);
		const bar = document.querySelector('[data-slot="save-bar"]') as HTMLElement;
		expect(within(bar).getByRole('status')).toHaveTextContent('All changes saved');
		expect(within(bar).getByRole('button', { name: 'Save profile' })).toBeDisabled();
		fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'demo-b' } });
		expect(within(bar).getByRole('status')).toHaveTextContent('Unsaved changes');
		fireEvent.click(within(bar).getByRole('button', { name: 'Discard changes' }));
		expect(screen.getByLabelText('Profile name')).toHaveValue('demo-a');
	});

	it('picks a theme from a segmented control without changing the page (FRM-4)', () => {
		inProvider(<FormsSection />);
		const theme = screen.getByRole('radiogroup', { name: 'Theme' });
		expect(
			within(theme)
				.getAllByRole('radio')
				.map((r) => r.textContent)
		).toEqual(['System', 'Dark', 'Black', 'Light']);
		expect(within(theme).getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
		fireEvent.click(within(theme).getByRole('radio', { name: 'Light' }));
		expect(within(theme).getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
		expect(screen.getByText('Light. Applied.')).toBeInTheDocument();
		expect(document.documentElement.classList.contains('light')).toBe(false);
	});

	it('asks who can open a link with nothing chosen, and says why a segment is off (FRM-4, ACT-5)', () => {
		inProvider(<FormsSection />);
		const share = screen.getByRole('radiogroup', { name: 'Who can open the link' });
		expect(within(share).queryByRole('radio', { checked: true })).toBeNull();
		expect(within(share).getByRole('radio', { name: 'Anyone with the link' })).toBeDisabled();
		const help = document.getElementById(share.getAttribute('aria-describedby') ?? '');
		expect(help).toHaveTextContent('Your sharing permissions do not allow links that anyone can open.');
		const create = screen.getByRole('button', { name: 'Create and copy link' });
		expect(create).toBeDisabled();
		fireEvent.click(within(share).getByRole('radio', { name: 'Only me (signed in)' }));
		expect(create).toBeEnabled();
	});

	it('shows the mark at its three sizes, decorative beside the name (WRD-3)', () => {
		inProvider(<NavigationSection />);
		const marks = [...document.querySelectorAll('[data-slot="app-mark"]')];
		expect(marks.map((m) => m.getAttribute('class')?.match(/size-\d/)?.[0])).toEqual([
			'size-5',
			'size-6',
			'size-8',
			'size-6'
		]);
		for (const mark of marks) expect(mark).toHaveAttribute('aria-hidden', 'true');
		expect(screen.getByText('local-llm')).toBeInTheDocument();
	});

	it("demonstrates the model picker's two-line rows, checking the one chosen (NAV-5)", () => {
		inProvider(<NavigationSection />);
		const list = screen.getByText('Writes, reviews and debugs code.').closest('[role="listbox"]') as HTMLElement;
		const options = within(list).getAllByRole('option');
		expect(options.map((o) => o.textContent)).toEqual([
			expect.stringContaining('Writes, reviews and debugs code.'),
			expect.stringContaining('qwen/qwen3.6-27b'),
			expect.stringContaining('ling-3.0-tiny'),
			expect.stringContaining('Not being served')
		]);
		expect(within(options[1]).getByText('qwen/qwen3.6-27b')).toHaveClass('font-mono');
		expect(options[0].textContent).toContain('(current)');
		fireEvent.click(options[1]);
		expect(within(list).getAllByRole('option')[1].textContent).toContain('(current)');
		expect(within(list).getAllByRole('option')[0].textContent).not.toContain('(current)');
	});

	it('groups the picker under Cloud and Local, a local model not served dimmed and saying so (NAV-5, #1240)', () => {
		const info = vi.spyOn(toast, 'info').mockImplementation(() => 0);
		inProvider(<NavigationSection />);
		const list = screen.getByText('Writes, reviews and debugs code.').closest('[role="listbox"]') as HTMLElement;
		expect(Array.from(list.querySelectorAll('[cmdk-group-heading]')).map((h) => h.textContent)).toEqual([
			'Cloud',
			'Local'
		]);
		const unserved = within(list).getByRole('option', { name: /Qwen 4/ });
		expect(unserved).toHaveAttribute('data-not-served', 'true');
		expect(unserved).toHaveClass('text-foreground-muted');
		fireEvent.click(unserved);
		expect(info).toHaveBeenCalledWith('In a chat, this opens “Serve it now?” for Qwen 4 (local)');
		expect(unserved.textContent).not.toContain('(current)');
		info.mockRestore();
	});

	it('shows a chip: a secondary pill of size chip that names its value (ACT-6, LAY-3)', () => {
		inProvider(<ActionsSection />);
		const chip = screen.getByRole('button', { name: 'Role: User' });
		expect(chip).toHaveAttribute('data-size', 'chip');
		expect(chip).toHaveAttribute('data-variant', 'secondary');
	});

	it('shows the floating button over scrolling text, and pressing it answers (COL-5, SHP-2, #1237)', () => {
		const success = vi.spyOn(toast, 'success').mockImplementation(() => 0);
		inProvider(<ActionsSection />);
		const jump = screen.getByRole('button', { name: 'Jump to latest' });
		expect(jump).toHaveAttribute('data-variant', 'floating');
		fireEvent.click(jump);
		expect(success).toHaveBeenCalledWith('Jumped to the latest message');
		success.mockRestore();
	});

	it('shows a disabled switch on and off, by itself and inside a disabled fieldset, each with its reason (ACT-5)', () => {
		inProvider(<ActionsSection />);
		const off = screen.getByRole('switch', { name: 'Image generation' });
		const on = screen.getByRole('switch', { name: 'Code interpreter' });
		expect(off).toBeDisabled();
		expect(off).toHaveAttribute('data-state', 'unchecked');
		expect(off).toHaveAccessibleDescription('Off on this install. Turn it on in Admin > Settings > Images.');
		expect(on).toBeDisabled();
		expect(on).toHaveAttribute('data-state', 'checked');
		const held = screen.getByRole('group', { name: 'Connections, while a change saves' });
		expect(held).toHaveAttribute('aria-busy', 'true');
		expect(within(held).getByText('Saving…')).toBeInTheDocument();
		const heldOn = within(held).getByRole('switch', { name: 'OpenAI-compatible connections' });
		const heldOff = within(held).getByRole('switch', { name: 'Ollama' });
		// Disabled by the fieldset alone, not by their own attribute.
		for (const sw of [heldOn, heldOff]) {
			expect(sw).toBeDisabled();
			expect(sw).not.toHaveAttribute('disabled');
		}
		expect(heldOn).toHaveAttribute('data-state', 'checked');
		expect(heldOff).toHaveAttribute('data-state', 'unchecked');
	});

	it('shows a page header with its count as a secondary badge after the name (LAY-5)', () => {
		inProvider(<NavigationSection />);
		const heading = screen.getByRole('heading', { level: 4, name: 'Knowledge' });
		const badge = heading.nextElementSibling as HTMLElement;
		expect(badge).toHaveAttribute('data-variant', 'secondary');
		expect(badge).toHaveTextContent('3 collections');
	});

	it('demonstrates a section’s sub-tabs: a named landmark of links, the open one current, counts as badges (NAV-2)', async () => {
		const router = inProvider(<NavigationSection />);
		const strip = screen.getByRole('navigation', { name: 'Users sections' });
		const overview = within(strip).getByRole('link', { name: 'Overview 12' });
		expect(overview).toHaveAttribute('aria-current', 'page');
		expect(within(overview).getByText('12')).toHaveAttribute('data-variant', 'secondary');
		fireEvent.click(within(strip).getByRole('link', { name: 'Groups 3' }));
		expect(await screen.findByText('The Groups section.')).toBeInTheDocument();
		expect(within(strip).getByRole('link', { name: 'Groups 3' })).toHaveAttribute('aria-current', 'page');
		expect(overview).not.toHaveAttribute('aria-current');
		expect(router.state.location.pathname).toBe('/ui');
		expect(router.state.location.hash).toBe('#ui-subtab-groups');
	});

	it('demonstrates the vertical tab list, which opens a tab on Enter and names a repeated one by its half (NAV-2)', () => {
		inProvider(<NavigationSection />);
		const list = screen.getByRole('tablist', { name: 'Settings' });
		const general = within(list).getByRole('tab', { name: 'General' });
		expect(general).toHaveAttribute('aria-selected', 'true');
		expect(screen.getByRole('tabpanel', { name: 'General' })).toHaveTextContent("The General tab's settings.");
		const server = within(list).getByRole('tab', { name: 'Server: General' });
		fireEvent.click(server);
		expect(server).toHaveAttribute('aria-selected', 'true');
		expect(screen.getByRole('tabpanel', { name: 'Server: General' })).toBeInTheDocument();
	});

	it('demonstrates a list chosen from by keyboard: the field keeps focus and the first item is highlighted (NAV-5)', () => {
		inProvider(<NavigationSection />);
		const field = screen.getByRole('combobox', { name: 'Search chats' });
		field.focus();
		expect(screen.getByRole('group', { name: 'Today' })).toBeInTheDocument();
		expect(screen.getByRole('group', { name: 'Previous 7 days' })).toBeInTheDocument();
		const [first, second] = screen.getAllByRole('option');
		expect(first).toHaveAttribute('aria-selected', 'true');
		fireEvent.keyDown(field, { key: 'ArrowDown' });
		expect(second).toHaveAttribute('aria-selected', 'true');
		expect(field).toHaveFocus();
		fireEvent.change(field, { target: { value: 'kiwi' } });
		expect(screen.getByText('No chats match. Check the spelling, or search archived chats.')).toBeInTheDocument();
	});

	it('demonstrates a missing thing said in place, under its example heading, with ways onward (NAV-3)', () => {
		inProvider(<StatesSection />);
		const gone = screen.getByRole('region', { name: 'This chat no longer exists.' });
		expect(within(gone).getByRole('heading', { level: 4 })).toHaveTextContent('This chat no longer exists.');
		expect(within(gone).getByRole('button', { name: 'New chat' })).toBeInTheDocument();
		expect(within(gone).getByRole('button', { name: 'Search chats' })).toBeInTheDocument();
	});

	it('guards the form with the shared useUnsavedChanges: leaving with changes asks first (FRM-3)', async () => {
		const router = inProvider(<FormsSection />);
		fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'demo-b' } });
		act(() => void router.navigate('/elsewhere'));
		const ask = await screen.findByRole('alertdialog', { name: 'Discard changes?' });
		expect(within(ask).getByRole('button', { name: 'Discard changes' })).toHaveAttribute('data-variant', 'destructive');
		fireEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
		expect(router.state.location.pathname).toBe('/ui');
		expect(screen.getByLabelText('Profile name')).toHaveValue('demo-b');
	});

	it('puts a field error in place of its help with the shared FieldMessage (FRM-2)', () => {
		inProvider(<FormsSection />);
		const field = screen.getByLabelText('Context size, tokens');
		const help = document.getElementById(field.getAttribute('aria-describedby') as string);
		expect(help).toHaveAttribute('data-slot', 'field-message');
		expect(help).toHaveTextContent('512 to 32768.');
		fireEvent.change(field, { target: { value: '40000' } });
		fireEvent.blur(field);
		expect(field).toHaveAttribute('aria-invalid', 'true');
		expect(screen.getByRole('alert')).toHaveTextContent('Enter a whole number of tokens between 512 and 32768.');
	});

	it('shows the shared empty state in its three modes: fresh, searched and filtered (STA-3)', () => {
		inProvider(<StatesSection />);
		const states = document.getElementById('states') as HTMLElement;
		expect(within(states).getByRole('heading', { name: 'No prompts yet' })).toBeInTheDocument();
		fireEvent.click(within(states).getByRole('button', { name: 'No results' }));
		expect(within(states).getByRole('heading', { name: 'Nothing matches “regresion”' })).toBeInTheDocument();
		fireEvent.click(within(states).getByRole('button', { name: 'Filtered out' }));
		expect(within(states).getByRole('heading', { name: 'Nothing matches these filters' })).toBeInTheDocument();
		fireEvent.click(within(states).getByRole('button', { name: 'Clear filters' }));
		expect(within(states).getByRole('heading', { name: 'No prompts yet' })).toBeInTheDocument();
	});
});
