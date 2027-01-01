// The settings page's Provider tools section: the memory provider's tools with a switch for
// each, and the way back to no choice. What the provider offers comes from the page's `connection`.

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
import type { Mode } from "../contract.ts";
import { messages } from "../messages.ts";
import { allowedToolNames, type ProviderTool } from "./model.ts";

/** What the Provider tools section shows and does. */
export type ProviderToolsProps = {
	/** The provider's tools from the connection, `undefined` until read (or for a reader without Edit). */
	readonly tools: readonly ProviderTool[] | undefined;
	/** The place's mode: what `null` allows. */
	readonly mode: Mode;
	/** The stored `providerTools` setting; `null`: every tool in Like Hermes, else the four default names. */
	readonly setting: readonly string[] | null;
	readonly pending: boolean;
	readonly error: string | undefined;
	/** Given only to an editor: allow or disallow tool `name`; `undefined` for a viewer or a read-only face. */
	readonly onToggle?: (name: string, on: boolean) => void;
	/** Back to no choice (`providerTools: null`); only for an editor. */
	readonly onDefaults?: () => void;
};

/** The provider tools with their switches. */
export function ProviderToolsSection(props: ProviderToolsProps) {
	const { tools, mode, setting, pending, error, onToggle, onDefaults } = props;
	const { t } = useMessages(messages);
	const list = tools ?? [];
	const allowed = allowedToolNames(list, setting, mode);
	const editing = onToggle !== undefined;
	return (
		<Stack data-web-provider-tools="" gap="xxSmall">
			<RowNote>{t("providerToolsNote")}</RowNote>
			{tools === undefined ? (
				editing ? (
					<RowNote>{t("providerToolsWorking")}</RowNote>
				) : (
					<RowNote data={{ "data-web-provider-edit-only": "" }}>{t("editOnly")}</RowNote>
				)
			) : list.length === 0 ? (
				<RowNote data={{ "data-web-provider-none": "" }}>{t("providerToolsNone")}</RowNote>
			) : editing ? (
				<RowList>
					{list.map((tool) => (
						<SwitchRow
							checked={allowed.has(tool.name)}
							data={{ "data-web-provider-tool": tool.name }}
							description={tool.description}
							disabled={pending}
							key={tool.name}
							label={tool.name}
							onChange={(on) => onToggle?.(tool.name, on)}
						/>
					))}
				</RowList>
			) : (
				<RowList>
					{list.map((tool) => (
						<ValueRow
							data={{ "data-web-provider-tool": tool.name }}
							description={tool.description}
							key={tool.name}
							label={tool.name}
							value={allowed.has(tool.name) ? t("allowed") : t("notAllowed")}
						/>
					))}
				</RowList>
			)}
			{editing && onDefaults !== undefined && setting !== null && list.length > 0 ? (
				<RowList>
					<ActionRow
						data={{ "data-web-provider-defaults": "" }}
						disabled={pending}
						label={t(mode === "like-hermes" ? "providerToolsAll" : "providerToolsDefaults")}
						onChoose={onDefaults}
					/>
				</RowList>
			) : null}
			<ErrorLine text={error} />
		</Stack>
	);
}
