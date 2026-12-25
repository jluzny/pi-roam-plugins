// The make form: which folder the new project reads. Left empty, it reads `DEFAULT_ROOT`.
import { Field, Input } from "@earendil-works/elanor-react";
import { type MakeProps, useMakeState, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { DEFAULT_ROOT } from "./contract.ts";
import { messages } from "./messages.ts";

export function ProjectMake({ onState, blocked, prefill }: MakeProps<{ readonly root?: string | undefined }>) {
	const { t } = useMessages(messages);
	const [folder, setFolder] = useState(prefill?.root ?? "");
	const root = folder.trim();
	useMakeState(
		onState,
		() =>
			root !== "" && !root.startsWith("/")
				? { kind: "missing", line: t("folderNotAbsolute") }
				: { kind: "ready", input: root === "" ? {} : { root } },
		[root, t],
	);
	return (
		<Field.Root>
			<Field.Label>{t("folder")}</Field.Label>
			<Input
				data-roadmap-folder=""
				disabled={blocked}
				onValueChange={(value: string) => setFolder(value)}
				placeholder={DEFAULT_ROOT}
				spellCheck={false}
				value={folder}
			/>
			<Field.Description>{t("folderHelp")}</Field.Description>
		</Field.Root>
	);
}
