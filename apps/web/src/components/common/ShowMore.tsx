import { Button } from '@/components/ui/button';

/** Under the first rows of a longer list: shows all of it, or the first rows again. */
export function ShowMore({ all, total, onToggle }: { all: boolean; total: number; onToggle: () => void }) {
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			aria-expanded={all}
			className="text-foreground-muted self-start px-2 font-normal"
			onClick={onToggle}
		>
			{all ? 'Show less' : `Show all ${total}`}
		</Button>
	);
}
