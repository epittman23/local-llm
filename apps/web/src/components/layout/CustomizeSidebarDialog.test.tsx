import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FlaskConical, House, Search } from 'lucide-react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { CustomizeSidebarDialog } from './CustomizeSidebarDialog';
import type { SidebarChoice } from './sidebarRows';

afterEach(cleanup);

const ROWS = [
	{ id: 'search', label: 'Search', icon: Search },
	{ id: 'home', label: 'Home', icon: House },
	{ id: 'playground', label: 'Playground', icon: FlaskConical }
];
// 'calendar' is saved, but this account may not use it: it has no row, and must survive.
const START: SidebarChoice[] = ['search', 'calendar', 'home', 'playground'].map((id) => ({ id, shown: id !== 'home' }));

function Harness({ onSave }: { onSave: (c: SidebarChoice[] | null) => void }) {
	const [choices, setChoices] = useState(START);
	const rows = choices.flatMap((c) => ROWS.filter((r) => r.id === c.id).map((r) => ({ ...r, shown: c.shown })));
	return (
		<CustomizeSidebarDialog
			open
			onOpenChange={vi.fn()}
			rows={rows}
			choices={choices}
			onSave={(change) => {
				const next = change?.(choices) ?? null;
				onSave(next);
				setChoices(next ?? START);
			}}
		/>
	);
}
const setup = () => {
	const onSave = vi.fn();
	render(
		<TooltipProvider>
			<Harness onSave={onSave} />
		</TooltipProvider>
	);
	return onSave;
};
const items = () => within(screen.getByRole('list', { name: 'Sidebar rows' })).getAllByRole('listitem');
const names = () => items().map((li) => li.textContent);
const button = (name: string) => screen.getByRole('button', { name });
const last = (onSave: ReturnType<typeof vi.fn>) => onSave.mock.lastCall?.[0].map((c: SidebarChoice) => c.id);
const dataTransfer = { setData: vi.fn(), effectAllowed: '' };

describe('CustomizeSidebarDialog', () => {
	it('keeps New chat first, with nothing to change it', () => {
		setup();
		expect(screen.getByText('Always first')).toBeInTheDocument();
		expect(screen.queryByRole('switch', { name: /New chat/ })).toBeNull();
		expect(names()).toEqual(['Search', 'Home', 'Playground']);
	});
	it('moves a row with its buttons, keeping focus on them and saying where it is (NAV-5)', () => {
		const onSave = setup();
		expect(button('Move Search up')).toBeDisabled();
		expect(button('Move Playground down')).toBeDisabled();
		// A real click focuses the button first.
		button('Move Playground up').focus();
		fireEvent.click(button('Move Playground up'));
		expect(names()).toEqual(['Search', 'Playground', 'Home']);
		expect(button('Move Playground up')).toHaveFocus();
		expect(screen.getByText('Playground is row 2 of 3')).toBeInTheDocument();
		fireEvent.click(button('Move Playground up'));
		// At the top its Up is disabled, so focus goes to its Down.
		expect(button('Move Playground down')).toHaveFocus();
		expect(last(onSave)).toEqual(['playground', 'search', 'calendar', 'home']);
	});
	it('shows and hides a row', () => {
		const onSave = setup();
		fireEvent.click(screen.getByRole('switch', { name: 'Show Home in the sidebar' }));
		expect(onSave).toHaveBeenCalledWith(START.map((c) => ({ ...c, shown: true })));
	});
	it('reorders by dragging, saving once, when it is dropped', () => {
		const onSave = setup();
		fireEvent.dragStart(items()[0], { dataTransfer });
		fireEvent.dragEnter(items()[1]);
		fireEvent.dragEnter(items()[2]);
		expect(names()).toEqual(['Home', 'Playground', 'Search']);
		expect(onSave).not.toHaveBeenCalled();
		fireEvent.drop(items()[2], { dataTransfer });
		expect(onSave).toHaveBeenCalledTimes(1);
		expect(last(onSave)).toEqual(['calendar', 'home', 'playground', 'search']);
	});
	it('puts a row back when its drag is cancelled', () => {
		const onSave = setup();
		fireEvent.dragStart(items()[0], { dataTransfer });
		fireEvent.dragEnter(items()[2]);
		fireEvent.dragEnd(items()[2]);
		expect(names()).toEqual(['Search', 'Home', 'Playground']);
		expect(onSave).not.toHaveBeenCalled();
	});
	it('goes back to the default with Reset, which keeps the focus and announces no move', () => {
		const onSave = setup();
		fireEvent.click(button('Move Playground up'));
		button('Reset').focus();
		fireEvent.click(button('Reset'));
		expect(onSave).toHaveBeenLastCalledWith(null);
		expect(names()).toEqual(['Search', 'Home', 'Playground']);
		expect(button('Reset')).toHaveFocus();
		expect(screen.queryByText(/is row/)).toBeNull();
	});
});
