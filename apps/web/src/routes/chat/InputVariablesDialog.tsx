import { useEffect, useState } from 'react';
import { SettingSelect } from '@/components/settings/controls';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

type Variable = {
	type?: string;
	options?: string[];
	placeholder?: string;
	default?: unknown;
	required?: boolean;
	[k: string]: unknown;
};

/**
 * Ports MessageInput/InputVariablesModal.svelte: a form for the `{{name}}`
 * variables in a prompt from the `/` command, one field per variable in the
 * type it declares (select, checkbox, textarea, or a native input type such
 * as date, number or color), prefilled with any default.
 */
export function InputVariablesDialog({
	variables,
	onSubmit,
	onCancel
}: {
	variables: Record<string, Variable> | null;
	onSubmit: (values: Record<string, unknown>) => void;
	onCancel: () => void;
}) {
	const [values, setValues] = useState<Record<string, unknown>>({});
	useEffect(() => {
		if (!variables) return;
		setValues(
			Object.fromEntries(
				Object.entries(variables).map(([k, v]) => [k, v.default ?? (v.type === 'checkbox' ? false : '')])
			)
		);
	}, [variables]);
	if (!variables) return null;
	const set = (k: string, v: unknown) => setValues((cur) => ({ ...cur, [k]: v }));
	return (
		<Dialog open onOpenChange={(o) => !o && onCancel()}>
			{/* Focus goes back to the message box from the caller (Save puts the
			    caret at the end of the filled prompt), not to whatever Radix
			    recorded on open: that was often <body>, and its delayed restore
			    could steal focus while the user was already typing again. */}
			<DialogContent className="max-w-md" onCloseAutoFocus={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle>Input Variables</DialogTitle>
					<DialogDescription className="sr-only">Fill in the prompt's variables</DialogDescription>
				</DialogHeader>
				<form
					className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto"
					onSubmit={(e) => {
						e.preventDefault();
						onSubmit(values);
					}}
				>
					{Object.entries(variables).map(([name, v]) => {
						const id = `var-${name}`;
						return (
							<div key={name} className="flex flex-col gap-1.5">
								<Label htmlFor={id}>{name}</Label>
								{v.type === 'select' ? (
									<SettingSelect
										id={id}
										className="w-full"
										value={String(values[name] ?? '')}
										onChange={(value) => set(name, value)}
									>
										<option value="">{v.placeholder ?? 'Select an option'}</option>
										{(v.options ?? []).map((o) => (
											<option key={o} value={o}>
												{o}
											</option>
										))}
									</SettingSelect>
								) : v.type === 'checkbox' ? (
									<Checkbox
										id={id}
										checked={Boolean(values[name])}
										onCheckedChange={(checked) => set(name, checked === true)}
									/>
								) : v.type === 'textarea' ? (
									<Textarea
										id={id}
										placeholder={v.placeholder}
										required={v.required}
										value={String(values[name] ?? '')}
										onChange={(e) => set(name, e.target.value)}
									/>
								) : (
									<Input
										id={id}
										type={v.type && v.type !== 'text' ? v.type : 'text'}
										placeholder={v.placeholder}
										required={v.required}
										value={String(values[name] ?? '')}
										onChange={(e) => set(name, e.target.value)}
									/>
								)}
							</div>
						);
					})}
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onCancel}>
							Cancel
						</Button>
						<Button type="submit">Save</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
