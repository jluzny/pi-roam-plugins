// The settings page's section for recording what a person types: the switch, and what was recorded here, without its
// text, with its deletion.

import { Stack } from "@earendil-works/elanor-react";
import {
	ActionRow,
	ErrorLine,
	RowList,
	RowNote,
	SwitchRow,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { Mode, RecordedConversation } from "../contract.ts";
import { messages } from "../messages.ts";

/** What the recording section shows and does. */
export type RecordingProps = {
	readonly mode: Mode;
	readonly on: boolean;
	/** The recorded conversations, `undefined` until read (or for a reader without Edit). */
	readonly recorded: readonly RecordedConversation[] | undefined;
	readonly pending: boolean;
	readonly error: string | undefined;
	/** Only for an editor. */
	readonly onSwitch?: (on: boolean) => void;
	/** Deletes one conversation's recorded messages, or all (`undefined`); only for an editor. */
	readonly onDelete?: (row: RecordedConversation | undefined) => void;
};

const day = (at: string): string => at.slice(0, 10);

/** The switch and what was recorded. */
export function RecordingSection(props: RecordingProps) {
	const { mode, on, recorded, pending, error, onSwitch, onDelete } = props;
	const { t } = useMessages(messages);
	const rows = recorded ?? [];
	const nameOf = (row: RecordedConversation) => (row.name === "" ? t("recordedUnnamed") : row.name);
	return (
		<Stack data-web-recording="" gap="xxSmall">
			<RowList>
				{onSwitch === undefined ? (
					<ValueRow
						data={{ "data-web-record": "" }}
						label={t("recordLabel")}
						value={on ? t("allowed") : t("notAllowed")}
					/>
				) : (
					<SwitchRow
						checked={on}
						data={{ "data-web-record": "" }}
						disabled={pending}
						label={t("recordLabel")}
						onChange={onSwitch}
					/>
				)}
			</RowList>
			<RowNote>{t("recordLine")}</RowNote>
			{on && mode !== "like-hermes" ? (
				<RowNote data={{ "data-web-record-mode": "" }}>{t("recordOnlyLikeHermes")}</RowNote>
			) : null}
			{recorded !== undefined && rows.length === 0 ? (
				<RowNote data={{ "data-web-recorded-none": "" }}>{t("recordedNone")}</RowNote>
			) : null}
			{rows.length > 0 ? (
				<RowList>
					{rows.map((row) => (
						<ValueRow
							data={{ "data-web-recorded": row.session }}
							description={t("recordedLine", row.count, day(row.lastAt))}
							key={`${row.profile}/${row.session}/${row.conversation}`}
							label={nameOf(row)}
							value={row.profile}
						/>
					))}
					{onDelete === undefined
						? null
						: rows.map((row) => (
								<ActionRow
									data={{ "data-web-recorded-delete": row.session }}
									disabled={pending}
									key={`delete ${row.profile}/${row.session}/${row.conversation}`}
									label={t("recordedDeleteOne", nameOf(row))}
									onChoose={() => onDelete(row)}
								/>
							))}
					{onDelete === undefined || rows.length < 2 ? null : (
						<ActionRow
							data={{ "data-web-recorded-delete-all": "" }}
							disabled={pending}
							label={t("recordedDelete")}
							onChoose={() => onDelete(undefined)}
						/>
					)}
				</RowList>
			) : null}
			<ErrorLine text={error} />
		</Stack>
	);
}
