// The settings page's Mode section: Ask first, Like Hermes or Manual, with a line saying what
// the chosen one does.

import { Stack } from "@earendil-works/elanor-react";
import { ErrorLine, PickRow, RowList, RowNote, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Mode } from "../contract.ts";
import { messages } from "../messages.ts";

/** What the Mode section shows and does. */
export type ModeProps = {
	readonly mode: Mode;
	readonly pending: boolean;
	readonly error: string | undefined;
	/** Picks another mode; `undefined` for a reader without Edit. */
	readonly onPick?: (mode: Mode) => void;
};

const MODE_LINES: Readonly<Record<Mode, "modeAskFirstLine" | "modeLikeHermesLine" | "modeManualLine">> = {
	"ask-first": "modeAskFirstLine",
	"like-hermes": "modeLikeHermesLine",
	manual: "modeManualLine",
};

/** The mode and what it does. */
export function ModeSection({ mode, pending, error, onPick }: ModeProps) {
	const { t } = useMessages(messages);
	const options: readonly { readonly value: Mode; readonly label: string }[] = [
		{ value: "ask-first", label: t("modeAskFirst") },
		{ value: "like-hermes", label: t("modeLikeHermes") },
		{ value: "manual", label: t("modeManual") },
	];
	return (
		<Stack data-web-mode="" gap="xxSmall">
			<RowList>
				<PickRow
					data={{ "data-web-mode-pick": "" }}
					label={t("modeLabel")}
					onPick={onPick}
					options={options}
					pending={pending}
					presentation="dropdown"
					value={mode}
				/>
			</RowList>
			<RowNote data={{ "data-web-mode-line": mode }}>{t(MODE_LINES[mode])}</RowNote>
			<ErrorLine text={error} />
		</Stack>
	);
}
