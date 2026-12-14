import { FileArchiveIcon, FolderUpIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { errorText } from '@/components/common/failureToast';
import { Spinner } from '@/components/common/Spinner';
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
import { SegmentedControl } from '@/components/ui/segmented-control';
import { previewSkillUpload, type SkillUploadPreview, uploadSkills } from '@/lib/apis/skills';
import { useAuthStore } from '@/lib/stores/authStore';
import { formatSize, SKILL_LIMITS } from './SkillFiles';

type Choice = 'replace' | 'cancel';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a skill in the preview is, in one line: its id, files and size. */
const summary = (s: SkillUploadPreview) => `/${s.id}, ${plural(s.files, 'file')}, ${formatSize(s.size)}`;

/**
 * Upload skill (Phase 2): pick a .zip, a folder or a .md, see what it would
 * create (nothing is written yet), decide Replace or Cancel for each id that
 * already exists (D5), then import. A 400 is shown in place with the server's
 * words, naming the file at fault.
 */
export function UploadSkillDialog({
	open,
	onOpenChange,
	onDone
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Called once the import has been written, so the list can refresh. */
	onDone: () => void;
}) {
	const token = useAuthStore((s) => s.token) ?? '';
	const fileInput = useRef<HTMLInputElement>(null);
	const folderInput = useRef<HTMLInputElement>(null);
	const [files, setFiles] = useState<File[]>([]);
	const [preview, setPreview] = useState<SkillUploadPreview[] | null>(null);
	const [choices, setChoices] = useState<Record<string, Choice>>({});
	const [busy, setBusy] = useState(false);
	const [importing, setImporting] = useState(false);
	// Counts previews asked for: one that returns after a newer pick or a close is ignored.
	const latest = useRef(0);
	const [problem, setProblem] = useState<string | null>(null);

	const reset = () => {
		latest.current++;
		setFiles([]);
		setPreview(null);
		setChoices({});
		setProblem(null);
		setBusy(false);
	};
	const close = (next: boolean) => {
		// An import in progress finishes first; the dialog stays open until it settles.
		if (importing) return;
		if (!next) reset();
		onOpenChange(next);
	};

	const choose = async (picked: File[]) => {
		if (picked.length === 0) return;
		setFiles(picked);
		setPreview(null);
		setProblem(null);
		setBusy(true);
		const mine = ++latest.current;
		try {
			const res = await previewSkillUpload(token, picked);
			if (mine !== latest.current) return;
			setPreview(res.skills);
			setChoices({});
		} catch (error) {
			if (mine !== latest.current) return;
			setProblem(errorText(error) ?? "The server couldn't check that upload.");
		} finally {
			if (mine === latest.current) setBusy(false);
		}
	};
	const pick = (input: HTMLInputElement | null) => {
		if (!input) return;
		const picked = [...(input.files ?? [])];
		input.value = '';
		void choose(picked);
	};

	const replaceIds = (preview ?? [])
		.filter((s) => s.exists && s.can_replace && choices[s.id] === 'replace')
		.map((s) => s.id);
	const creates = (preview ?? []).filter((s) => !s.exists && !s.reason);
	const toImport = creates.length + replaceIds.length;
	const refused = (preview ?? []).filter((s) => !s.exists && s.reason).length;

	const confirm = async () => {
		setBusy(true);
		setImporting(true);
		setProblem(null);
		try {
			const res = await uploadSkills(token, files, replaceIds);
			const parts = [
				res.created.length > 0 && `${plural(res.created.length, 'skill')} created`,
				res.replaced.length > 0 && `${plural(res.replaced.length, 'skill')} replaced`,
				res.skipped.length > 0 && `${plural(res.skipped.length, 'skill')} skipped`
			].filter(Boolean);
			toast.success(parts.length ? `${parts.join(', ')}.` : 'Nothing was imported.');
			onDone();
			setImporting(false);
			reset();
			onOpenChange(false);
		} catch (error) {
			setProblem(errorText(error) ?? "The server couldn't import that upload.");
			setBusy(false);
			setImporting(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={close}>
			<DialogContent className="sm:max-w-xl" showCloseButton={!importing}>
				<DialogHeader>
					<DialogTitle>Upload skill</DialogTitle>
					<DialogDescription>
						Choose a .zip, a folder or a single .md file. {SKILL_LIMITS} Nothing is written until you import.
					</DialogDescription>
				</DialogHeader>
				<DialogBody className="flex flex-col gap-3">
					<input
						ref={fileInput}
						type="file"
						accept=".zip,.md"
						hidden
						aria-label="Choose a .zip or .md file"
						onChange={(e) => pick(e.target)}
					/>
					<input
						ref={folderInput}
						type="file"
						hidden
						multiple
						aria-label="Choose a folder"
						// Not in React's types: the picker returns every file with its relative path.
						{...{ webkitdirectory: '' }}
						onChange={(e) => pick(e.target)}
					/>
					<div className="flex flex-wrap gap-2">
						<Button type="button" variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
							<FileArchiveIcon aria-hidden />
							Choose .zip or .md
						</Button>
						<Button type="button" variant="outline" disabled={busy} onClick={() => folderInput.current?.click()}>
							<FolderUpIcon aria-hidden />
							Choose folder
						</Button>
					</div>

					{problem && (
						<p role="alert" className="text-danger text-dense break-words">
							{problem}
						</p>
					)}
					{busy && preview === null && !problem && (
						<div className="flex items-center gap-2 text-foreground-muted text-dense">
							<Spinner className="size-4" /> Checking the upload…
						</div>
					)}

					{preview !== null &&
						(preview.length === 0 ? (
							<p className="text-foreground-muted text-dense">No skills were found in that upload.</p>
						) : (
							<ul
								aria-label="Skills in this upload"
								className="border-border-control divide-border-control divide-y rounded-lg border"
							>
								{preview.map((s) => (
									<li key={s.id} className="flex flex-col gap-2 px-3 py-2">
										<div className="min-w-0">
											<p className="text-dense font-medium break-words">{s.name}</p>
											<p className="text-foreground-muted text-caption break-words">{summary(s)}</p>
											{s.description && (
												<p className="text-foreground-muted text-caption break-words">{s.description}</p>
											)}
										</div>
										{s.exists && s.can_replace ? (
											<div className="flex flex-wrap items-center gap-2">
												<p className="text-dense">
													“{s.id}” already exists. Replace it with this upload, or leave it as it is?
												</p>
												<SegmentedControl
													aria-label={`What to do with ${s.id}`}
													value={choices[s.id] ?? 'cancel'}
													onValueChange={(value) => setChoices((c) => ({ ...c, [s.id]: value }))}
													options={[
														{ value: 'replace', label: 'Replace' },
														{ value: 'cancel', label: 'Cancel' }
													]}
												/>
											</div>
										) : s.reason ? (
											<p className="text-danger text-dense">
												{s.exists ? `“${s.id}” already exists and can't be replaced: ` : "Can't be imported: "}
												{s.reason}
											</p>
										) : s.exists ? (
											<p className="text-danger text-dense">“{s.id}” already exists and can't be replaced.</p>
										) : (
											<p className="text-foreground-muted text-dense">New skill.</p>
										)}
									</li>
								))}
							</ul>
						))}
				</DialogBody>
				{refused > 0 && (
					<p className="text-foreground-muted text-dense">
						{refused === 1
							? "1 skill can't be imported and will be left out."
							: `${refused} skills can't be imported and will be left out.`}
					</p>
				)}
				<DialogFooter>
					<Button type="button" variant="outline" disabled={importing} onClick={() => close(false)}>
						Cancel
					</Button>
					<Button type="button" disabled={busy || preview === null || toImport === 0} onClick={confirm}>
						{busy && preview !== null ? 'Importing…' : toImport > 1 ? `Import ${toImport} skills` : 'Import skill'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
