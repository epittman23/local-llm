import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';

const key = (id: string) => `sidebar.section.${id}`;

/** Whether a list of the sidebar is open, remembered in this browser; open until it is closed. */
export function useSectionOpen(id: string): [boolean, (open: boolean) => void] {
	const [open, setOpen] = useState(() => {
		try {
			return localStorage.getItem(key(id)) !== 'closed';
		} catch {
			return true;
		}
	});
	return [
		open,
		(next) => {
			setOpen(next);
			try {
				localStorage.setItem(key(id), next ? 'open' : 'closed');
			} catch {
				// Storage is off: it opens again on the next load.
			}
		}
	];
}

/** One of the sidebar's lists (LAY-7): a quiet heading that shows and hides it, with the list's own buttons at the right. */
export function SidebarSection({
	label,
	open,
	onOpenChange,
	actions,
	children
}: {
	label: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	actions?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section aria-label={label} className="mt-3">
			<div className="flex items-center">
				{/* A show/hide toggle is not a menu trigger: open, it keeps the ghost button's resting look. */}
				<Button
					type="button"
					variant="ghost"
					size="xs"
					className="aria-expanded:hover:bg-muted min-w-0 shrink justify-start aria-expanded:bg-transparent"
					aria-expanded={open}
					onClick={() => onOpenChange(!open)}
				>
					<span className="text-foreground-muted text-dense font-normal">{label}</span>
					{open ? (
						<ChevronDown aria-hidden className="text-foreground-muted size-3" />
					) : (
						<ChevronRight aria-hidden className="text-foreground-muted size-3" />
					)}
				</Button>
				{actions && <div className="mr-1 ml-auto flex items-center gap-0.5">{actions}</div>}
			</div>
			{open && children}
		</section>
	);
}
