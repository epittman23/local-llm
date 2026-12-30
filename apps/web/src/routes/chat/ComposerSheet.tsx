import { BookOpen, Camera, ChevronRight, CircleAlert, Files, Link, type LucideIcon, Plus, Wrench } from 'lucide-react';
import { type ComponentProps, useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { RowButton } from '@/components/ui/row-button';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { EffortMenu, useForeignEffort } from './EffortMenu';
import {
	type AttachMenu,
	type IntegrationsMenu,
	LibraryItems,
	offeredFeatures,
	ToolSwitches,
	toolsOn,
	useAttach
} from './InputMenus';

const TILE = 'h-auto min-h-18 flex-col gap-1 rounded-2xl px-1 py-2';

function Tile({ Icon, label, ...props }: { Icon: LucideIcon; label: string } & ComponentProps<typeof Button>) {
	return (
		<Button type="button" variant="secondary" className={TILE} {...props}>
			<Icon aria-hidden className="size-5" />
			<span className="text-dense">{label}</span>
		</Button>
	);
}

/**
 * The phone's one button beside the message (LAY-9): what the wide composer's
 * toolbar holds, in a sheet from the bottom. Its badge counts the tools that
 * are on, so what goes with a message still shows with the sheet closed.
 */
export function ComposerSheet({
	attach: attachProps,
	tools: toolsProps,
	effort
}: {
	attach: ComponentProps<typeof AttachMenu>;
	tools: ComponentProps<typeof IntegrationsMenu>;
	effort: ComponentProps<typeof EffortMenu>;
}) {
	const [open, setOpen] = useState(false);
	const ids = useId();
	const attach = useAttach(attachProps);
	const { tools, toolIds, onToolIds, buttons, toggles, onToggles } = toolsProps;
	const features = offeredFeatures(buttons);
	const on = toolsOn(toolsProps);
	const foreign = useForeignEffort(effort);
	const then = (act: () => void) => () => {
		setOpen(false);
		act();
	};
	const name = ['Add to message', on > 0 && `${on} ${on === 1 ? 'tool' : 'tools'} on`, foreign].filter(Boolean);
	return (
		<>
			{attach.elements}
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetTrigger asChild>
					<Button
						type="button"
						variant="secondary"
						size="icon"
						className="relative rounded-full"
						aria-label={name.join(', ')}
					>
						<Plus aria-hidden className="size-5" />
						{foreign ? (
							<CircleAlert
								aria-hidden
								className="text-warning bg-surface-1 absolute -top-0.5 -right-0.5 size-4 rounded-full"
							/>
						) : (
							on > 0 && (
								<Badge data-numeric className="absolute -top-0.5 -right-0.5 h-4 min-w-4 justify-center px-1">
									{on}
								</Badge>
							)
						)}
					</Button>
				</SheetTrigger>
				<SheetContent
					side="bottom"
					aria-describedby={undefined}
					className="max-h-[80dvh] gap-3 overflow-y-auto rounded-t-3xl px-4 pt-3 pb-3"
				>
					<SheetTitle className="flex min-h-11 items-center">Add to message</SheetTitle>
					<div className="grid auto-cols-fr grid-flow-col gap-2">
						{attach.takePhoto && (
							<Tile Icon={Camera} label="Camera" disabled={!attachProps.canUpload} onClick={then(attach.takePhoto)} />
						)}
						<Tile Icon={Files} label="Files" disabled={!attachProps.canUpload} onClick={then(attach.upload)} />
						<Tile Icon={Link} label="Web page" disabled={!attachProps.canWeb} onClick={then(attach.webPage)} />
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Tile Icon={BookOpen} label="Library" />
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" side="top" className="w-56">
								<LibraryItems
									attach={{
										...attach,
										pick: (kind) => then(() => attach.pick(kind))(),
										insertPrompt: attach.insertPrompt && then(attach.insertPrompt)
									}}
									notesEnabled={attachProps.notesEnabled}
								/>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
					<div className="divide-border-divider flex flex-col divide-y">
						{features.map(({ key, label, Icon }) => (
							<label
								key={key}
								htmlFor={`${ids}-${key}`}
								className="flex min-h-12 cursor-pointer items-center gap-3 px-2"
							>
								<Icon aria-hidden className="size-5" />
								<span className="flex-1">{label}</span>
								<Switch
									id={`${ids}-${key}`}
									aria-label={label}
									checked={toggles[key]}
									onCheckedChange={(v) => onToggles({ ...toggles, [key]: v })}
								/>
							</label>
						))}
						{tools.length > 0 && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<RowButton
										aria-label={`Tools: ${toolIds.length ? `${toolIds.length} on` : 'none on'}`}
										className="flex min-h-12 items-center gap-3 px-2"
									>
										<Wrench aria-hidden className="size-5" />
										<span className="flex-1">Tools</span>
										<span className="text-foreground-muted">{toolIds.length ? `${toolIds.length} on` : 'None'}</span>
										<ChevronRight aria-hidden className="text-foreground-muted size-4" />
									</RowButton>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" side="top" className="w-64" onKeyDown={(e) => e.stopPropagation()}>
									<ToolSwitches tools={tools} toolIds={toolIds} onToolIds={onToolIds} />
								</DropdownMenuContent>
							</DropdownMenu>
						)}
						<EffortMenu {...effort} row />
					</div>
				</SheetContent>
			</Sheet>
		</>
	);
}
