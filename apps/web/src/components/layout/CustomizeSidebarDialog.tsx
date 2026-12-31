import { ArrowDown, ArrowUp, GripVertical, Lock, RotateCcw, SquarePen } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Tip } from '@/components/common/Tip';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { moveChoice, type SaveChoices, type SidebarChoice, type SidebarRowState, stepChoice } from './sidebarRows';

type Props = {
	rows: SidebarRowState[];
	choices: SidebarChoice[];
	onSave: SaveChoices;
};

/**
 * Shows, hides and reorders the sidebar's rows. Each change applies and is
 * saved at once (a drag, when it is dropped). A row moves by dragging it or
 * with its two buttons, which is the way in for the keyboard and for touch
 * (NAV-5); the move is said to a screen reader.
 */
export function CustomizeSidebarDialog({
	open,
	onOpenChange,
	...props
}: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Customize sidebar</DialogTitle>
					<DialogDescription>
						A row you turn off moves to More. Drag a row, or use its arrows, to reorder.
					</DialogDescription>
				</DialogHeader>
				<Rows {...props} />
				<DialogFooter>
					<Button type="button" variant="ghost" onClick={() => props.onSave(null)}>
						<RotateCcw aria-hidden /> Reset
					</Button>
					<Button type="button" onClick={() => onOpenChange(false)}>
						Done
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function Rows({ rows, choices, onSave }: Props) {
	const [drag, setDrag] = useState<{ id: string; choices: SidebarChoice[] } | null>(null);
	const [moved, setMoved] = useState<{ id: string; by: 'up' | 'down' } | null>(null);
	const list = useRef<HTMLUListElement>(null);
	const order = drag ? drag.choices.map((c) => c.id) : null;
	const shown = order ? rows.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : rows;

	// Moving a row moves its button, which can lose focus, and at an end the
	// button is disabled: focus goes back to it, or to the row's other one,
	// before the next key press can miss it.
	const place = moved ? rows.findIndex((r) => r.id === moved.id) : -1;
	useLayoutEffect(() => {
		if (!moved || place < 0) return;
		// Only when the move took the focus: not off Reset, or a switch, that was used since.
		const at = document.activeElement;
		if (at && at !== document.body && !(at instanceof HTMLElement && at.dataset.move === moved.id)) {
			setMoved(null);
			return;
		}
		const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>(`[data-move="${moved.id}"]`) ?? [])];
		const target = buttons.find((b) => b.dataset.by === moved.by && !b.disabled) ?? buttons.find((b) => !b.disabled);
		target?.focus();
	}, [moved, place]);

	const step = (index: number, by: 'up' | 'down') => {
		// From the choices as they are now: a second quick press can come before the first is drawn.
		const { id } = rows[index];
		onSave((current) =>
			stepChoice(
				current,
				id,
				by,
				rows.map((r) => r.id)
			)
		);
		setMoved({ id, by });
	};

	return (
		<DialogBody>
			<div className="text-foreground-muted flex h-10 items-center gap-2 px-2 pointer-coarse:h-12">
				<Lock aria-hidden className="size-4" />
				<SquarePen aria-hidden className="size-4" />
				<span className="flex-1">New chat</span>
				<span className="text-dense">Always first</span>
			</div>
			<ul
				ref={list}
				aria-label="Sidebar rows"
				onDragOver={(e) => drag && e.preventDefault()}
				onDrop={(e) => {
					e.preventDefault();
					if (drag && drag.choices !== choices) onSave(() => drag.choices);
					setDrag(null);
				}}
			>
				{shown.map((row, i) => (
					<li
						key={row.id}
						draggable
						onDragStart={(e) => {
							e.dataTransfer.effectAllowed = 'move';
							e.dataTransfer.setData('text/plain', row.label);
							setMoved(null);
							setDrag({ id: row.id, choices });
						}}
						onDragEnter={() =>
							drag && drag.id !== row.id && setDrag({ ...drag, choices: moveChoice(drag.choices, drag.id, row.id) })
						}
						// A drop has cleared it already; a drag let go elsewhere or cancelled changes nothing.
						onDragEnd={() => setDrag(null)}
						className={cn(
							'hover:bg-surface-3 flex h-10 cursor-grab items-center gap-2 rounded-lg px-2 pointer-coarse:h-12',
							drag?.id === row.id && 'bg-surface-3'
						)}
					>
						<GripVertical aria-hidden className="text-foreground-muted size-4" />
						<row.icon aria-hidden className="size-4" />
						<span className="min-w-0 flex-1 truncate">{row.label}</span>
						<Tip content="Move up">
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								data-move={row.id}
								data-by="up"
								aria-label={`Move ${row.label} up`}
								disabled={i === 0}
								onClick={() => step(i, 'up')}
							>
								<ArrowUp aria-hidden />
							</Button>
						</Tip>
						<Tip content="Move down">
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								data-move={row.id}
								data-by="down"
								aria-label={`Move ${row.label} down`}
								disabled={i === shown.length - 1}
								onClick={() => step(i, 'down')}
							>
								<ArrowDown aria-hidden />
							</Button>
						</Tip>
						<Switch
							aria-label={`Show ${row.label} in the sidebar`}
							checked={row.shown}
							onCheckedChange={(on) =>
								onSave((current) => current.map((c) => (c.id === row.id ? { ...c, shown: on } : c)))
							}
						/>
					</li>
				))}
			</ul>
			<p aria-live="polite" className="sr-only">
				{moved && place >= 0 ? `${rows[place].label} is row ${place + 1} of ${rows.length}` : ''}
			</p>
		</DialogBody>
	);
}
