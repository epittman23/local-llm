import { useState } from 'react';
import { CustomizeSidebarDialog } from '@/components/layout/CustomizeSidebarDialog';
import { DEFAULT_CHOICES, SIDEBAR_ROWS } from '@/components/layout/sidebarRows';
import { Button } from '@/components/ui/button';

/** The real dialog on invented choices: nothing here is saved. */
export function CustomizeSidebarDemo() {
	const [open, setOpen] = useState(false);
	const [choices, setChoices] = useState(DEFAULT_CHOICES);
	const rows = choices.flatMap((c) => SIDEBAR_ROWS.filter((r) => r.id === c.id).map((r) => ({ ...r, shown: c.shown })));
	return (
		<>
			<Button type="button" variant="outline" onClick={() => setOpen(true)}>
				Customize sidebar
			</Button>
			<CustomizeSidebarDialog
				open={open}
				onOpenChange={setOpen}
				rows={rows}
				choices={choices}
				onSave={(change) => setChoices((current) => change?.(current) ?? DEFAULT_CHOICES)}
			/>
		</>
	);
}
