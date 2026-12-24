import { useQueries } from '@tanstack/react-query';
import { Brain } from 'lucide-react';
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
import { getModelReasoning } from '@/lib/apis/models';
import { useAuthStore } from '@/lib/stores/authStore';
import { controlsFor, EFFORT_OFF, effortChoices, effortLabel } from './effort';
import { notServed } from './localModels';
import type { ChatModel } from './useModels';

/** While a served model has not said what it supports (it is still loading), it is asked again this often. */
const ASK_AGAIN_MS = 5000;
const isLocal = (m: ChatModel) => Boolean(m.local) || m.connection_type === 'local';

/** The effort choices for the models a message goes to, or null while they are unknown. */
export function useEffortChoices(models: ChatModel[]): string[] | null {
	const token = useAuthStore((s) => s.token) ?? '';
	const asked = useQueries({
		queries: models.map((m) => ({
			// Serving another profile changes what the same connection answers.
			queryKey: ['model-reasoning', m.id, m.local?.served ?? null],
			enabled: Boolean(token) && !notServed(m),
			staleTime: 60_000,
			queryFn: () => getModelReasoning(token, m.id),
			refetchInterval: (q: { state: { data?: { known: boolean } } }) =>
				isLocal(m) && q.state.data?.known === false ? ASK_AGAIN_MS : false
		}))
	});
	return effortChoices(models.map((m, i) => controlsFor(isLocal(m), asked[i]?.data)));
}

/**
 * How much the model thinks before it answers, in the composer (#1264): the
 * chat's own `reasoning_effort`, the same value as in Activity's Controls.
 * Default sends none, so the model's entry or its server decides. A model with
 * no reasoning control shows no menu, unless the chat still holds a value: then
 * the menu stays, so the value can be seen and cleared.
 */
export function EffortMenu({ models, ...rest }: { models: ChatModel[] } & Pick<ViewProps, 'value' | 'onChange'>) {
	const own = models.length === 1 ? models[0].info?.params?.reasoning_effort : undefined;
	return (
		<EffortMenuView
			choices={useEffortChoices(models)}
			entryDefault={typeof own === 'string' ? own : undefined}
			{...rest}
		/>
	);
}

type ViewProps = {
	/** What the models support, or null while that is unknown. */
	choices: string[] | null;
	/** The level the model's own entry sets, named beside Default. */
	entryDefault?: string;
	value: string | null | undefined;
	onChange: (value: string | undefined) => void;
};

/** The menu itself, from choices already known (`/ui` shows it without a server). */
export function EffortMenuView({ choices, entryDefault, value, onChange }: ViewProps) {
	const stored = value || '';
	const chosen = stored === 'off' ? EFFORT_OFF : stored;
	if (!chosen && !choices?.length) return null;
	// Kept from another model, or typed in Controls: shown, and marked once the models have said what they support.
	const foreign = Boolean(chosen && choices && !choices.includes(chosen));
	const defaultLabel = entryDefault ? `Default (${effortLabel(entryDefault)})` : 'Default';
	const items = [...(choices ?? []), ...(chosen && !choices?.includes(chosen) ? [chosen] : [])];
	const current = chosen ? effortLabel(chosen) : defaultLabel;
	return (
		<DropdownMenu>
			<Tip content={foreign ? 'Reasoning effort: not supported by this model' : 'Reasoning effort'}>
				<DropdownMenuTrigger asChild>
					<Button
						type="button"
						aria-label={`Reasoning effort: ${current}${foreign ? ', not supported by this model' : ''}`}
						variant="ghost"
						size={chosen ? 'sm' : 'icon-sm'}
						className={foreign ? 'text-warning' : undefined}
					>
						<Brain aria-hidden className="size-4" />
						{chosen && effortLabel(chosen)}
					</Button>
				</DropdownMenuTrigger>
			</Tip>
			<DropdownMenuContent align="start" side="top" className="w-56">
				<DropdownMenuLabel>Reasoning effort</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={chosen} onValueChange={(v) => onChange(v || undefined)}>
					<DropdownMenuRadioItem value="">{defaultLabel}</DropdownMenuRadioItem>
					{items.map((item) => (
						<DropdownMenuRadioItem key={item} value={item}>
							{effortLabel(item)}
							{foreign && item === chosen && ' (not supported)'}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
