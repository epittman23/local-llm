import { useQueries } from '@tanstack/react-query';
import { Brain, ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import { Tip } from '@/components/common/Tip';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { RowButton } from '@/components/ui/row-button';
import { getModelReasoning } from '@/lib/apis/models';
import { useAuthStore } from '@/lib/stores/authStore';
import { cn } from '@/lib/utils';
import { controlsFor, EFFORT_OFF, effortChoices, effortLabel } from './effort';
import { notServed } from './localModels';
import type { ChatModel } from './useModels';

/** While a served model has not said what it supports (it is still loading), it is asked again this often... */
const ASK_AGAIN_MS = 5000;
/** ...for five minutes: a local server that never reports it (Ollama) is then left alone. */
const ASK_AGAIN_TIMES = 60;
const isLocal = (m: ChatModel) => Boolean(m.local) || m.connection_type === 'local';

/** What is wrong with the effort a message goes with, in words, when the models do not offer it; else null. */
export function useForeignEffort({
	models,
	personalDefault,
	value
}: Pick<Parameters<typeof EffortMenu>[0], 'models' | 'personalDefault' | 'value'>): string | null {
	const { choices, entryDefault } = useEffort(models);
	const effective = canonical(value) || canonical((personalDefault as string | undefined) || entryDefault);
	return effective && choices && !choices.includes(effective)
		? `reasoning effort ${effortLabel(effective)} is not offered`
		: null;
}

/** What the models a message goes to support (null while unknown), and the effort a single one's entry sets. */
function useEffort(models: ChatModel[]): { choices: string[] | null; entryDefault: string | undefined } {
	const token = useAuthStore((s) => s.token) ?? '';
	const asked = useQueries({
		queries: models.map((m) => ({
			// Serving another profile changes what the same connection answers.
			queryKey: ['model-reasoning', m.id, m.local?.served ?? null],
			enabled: Boolean(token) && !notServed(m),
			staleTime: 60_000,
			queryFn: () => getModelReasoning(token, m.id),
			refetchInterval: (q: { state: { data?: { known: boolean }; dataUpdateCount: number } }) =>
				isLocal(m) && q.state.data?.known === false && q.state.dataUpdateCount < ASK_AGAIN_TIMES ? ASK_AGAIN_MS : false
		}))
	});
	return {
		choices: effortChoices(models.map((m, i) => controlsFor(isLocal(m), asked[i]?.data))),
		entryDefault: (models.length === 1 && asked[0]?.data?.default) || undefined
	};
}

/**
 * How much the model thinks before it answers, under the composer (#1264): the
 * chat's own `reasoning_effort`, the same value as in Activity's Controls.
 * Default leaves it out, so the person's own default parameter applies, else
 * the model's entry, else its server. A model with no reasoning control shows
 * no menu, unless an effort is set all the same: then the menu stays, so it
 * can be seen and changed.
 */
export function EffortMenu({
	models,
	personalDefault,
	...rest
}: { models: ChatModel[]; personalDefault?: unknown } & Pick<ViewProps, 'value' | 'onChange' | 'row'>) {
	const { choices, entryDefault } = useEffort(models);
	const personal = typeof personalDefault === 'string' && personalDefault ? personalDefault : undefined;
	return (
		<EffortMenuView choices={choices} inherited={personal ?? entryDefault} several={models.length > 1} {...rest} />
	);
}

type ViewProps = {
	/** What the models support, or null while that is unknown. */
	choices: string[] | null;
	/** The effort Default stands for, when something sets one. */
	inherited?: string;
	/** Whether the message goes to more than one model. */
	several?: boolean;
	value: string | null | undefined;
	onChange: (value: string | undefined) => void;
	/** A row of the phone's sheet, with its name and value written out, instead of the quiet button under the composer. */
	row?: boolean;
};

const canonical = (value: string | null | undefined) => (value === 'off' ? EFFORT_OFF : value || '');

/** The menu itself, from choices already known (`/ui` shows it without a server). */
export function EffortMenuView({ choices, inherited, several, value, onChange, row }: ViewProps) {
	const chosen = canonical(value);
	// What the message is sent with: kept from another model, typed in Controls or inherited, it may be one these do not offer.
	const effective = chosen || canonical(inherited);
	const foreign = Boolean(effective && choices && !choices.includes(effective));
	if (!chosen && !choices?.length && !foreign) return null;
	const notOffered = several ? 'not offered for every chosen model' : 'not offered for this model';
	const defaultLabel = inherited ? `Default (${effortLabel(inherited)})` : 'Default';
	const items = [...(choices ?? []), ...(chosen && !choices?.includes(chosen) ? [chosen] : [])];
	const current = chosen ? effortLabel(chosen) : defaultLabel;
	const name = `Reasoning effort: ${current}${foreign ? `, ${notOffered}` : ''}`;
	return (
		<DropdownMenu>
			{row ? (
				<DropdownMenuTrigger asChild>
					<RowButton aria-label={name} className="flex min-h-11 items-center gap-3 px-2">
						<Brain aria-hidden className="size-5" />
						<span className="flex-1">Reasoning effort</span>
						<span className={cn('flex items-center gap-1.5', foreign ? 'text-warning' : 'text-foreground-muted')}>
							{foreign && <CircleAlert aria-hidden className="size-4" />}
							{foreign ? `${effortLabel(effective)}, ${notOffered}` : current}
						</span>
						<ChevronRight aria-hidden className="text-foreground-muted size-4" />
					</RowButton>
				</DropdownMenuTrigger>
			) : (
				<Tip content={foreign ? `Reasoning effort: ${effortLabel(effective)} is ${notOffered}` : 'Reasoning effort'}>
					<DropdownMenuTrigger asChild>
						<Button
							type="button"
							// The words on the button are in its name, so it can be asked for by them.
							aria-label={effective ? name : 'Reasoning effort: Default effort'}
							variant="ghost"
							size="sm"
							className={cn('font-normal', foreign ? 'text-warning' : 'text-foreground-muted')}
						>
							{foreign && <CircleAlert aria-hidden className="size-4" />}
							{effective ? effortLabel(effective) : 'Default effort'}
							<ChevronDown aria-hidden className="size-4" />
						</Button>
					</DropdownMenuTrigger>
				</Tip>
			)}
			<DropdownMenuContent align="end" side="top" className="w-56">
				<DropdownMenuLabel>Reasoning effort</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={chosen} onValueChange={(v) => onChange(v || undefined)}>
					<DropdownMenuRadioItem value="">{defaultLabel}</DropdownMenuRadioItem>
					{items.map((item) => (
						<DropdownMenuRadioItem key={item} value={item}>
							{effortLabel(item)}
							{foreign && item === chosen && ' (not offered)'}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
