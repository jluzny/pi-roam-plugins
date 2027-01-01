// The settings page's Connection section: the main profile, picked from the profiles on the
// server's machine (with the suggestion marked, which a person confirms by picking it), the state of each used profile
// and Disconnect. Only an editor sees controls; a viewer sees the values.

import { Radio, SelectionControlAndLabel, Stack } from "@earendil-works/elanor-react";
import { ActionRow, ErrorLine, RowList, RowNote, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { BackendChoice, ConnectionState } from "../contract.ts";
import { messages } from "../messages.ts";
import type { ConnectionsData, ProfileListData } from "./model.ts";

/** What the Connection section shows and does. */
export type ConnectionProps = {
	readonly backend: BackendChoice;
	readonly profile: string;
	/** The profiles on the server's machine, `undefined` until read. */
	readonly profiles: ProfileListData | undefined;
	readonly profilesLoading: boolean;
	/** The words of the failure to read the profiles, if any. */
	readonly profilesError: string | undefined;
	/** Each used profile's state and the provider tools, `undefined` until read. */
	readonly connection: ConnectionsData | undefined;
	/** The words of the failure to read the connection state, if any. */
	readonly connectionError: string | undefined;
	readonly pending: boolean;
	readonly error: string | undefined;
	/** Picks (and connects) `profile`; `undefined` for a reader without Edit. */
	readonly onPick?: (profile: string) => void;
	/** Disconnects here (backend off); `undefined` for a reader without Edit. */
	readonly onDisconnect?: () => void;
};

const STATE_LABELS: Readonly<Record<ConnectionState, "stateOff" | "stateLoading" | "stateReady">> = {
	off: "stateOff",
	loading: "stateLoading",
	ready: "stateReady",
};

/** The profiles to show: the server's list, the suggestions, the stored one and every profile the connection reports. */
export function profileChoices(
	profiles: ProfileListData | undefined,
	profile: string,
	connection?: ConnectionsData,
): string[] {
	const names = [
		...(profiles?.profiles ?? []),
		...(profiles?.suggested ?? []),
		...(profile === "" ? [] : [profile]),
		...(connection?.profiles.map((entry) => entry.profile) ?? []),
	];
	return [...new Set(names)];
}

/** The main profile, the profiles and their state. */
export function ConnectionSection({
	backend,
	profile,
	profiles,
	profilesLoading,
	profilesError,
	connection,
	connectionError,
	pending,
	error,
	onPick,
	onDisconnect,
}: ConnectionProps) {
	const { t } = useMessages(messages);
	const connected = backend === "hermes" && profile !== "";
	const suggested = profiles?.suggested ?? [];
	const choices = profileChoices(profiles, profile, connection);
	const editing = onPick !== undefined;
	return (
		<Stack data-web-connection="" gap="xxSmall">
			<RowNote data={{ "data-web-connection-line": connected ? "connected" : "off" }}>
				{connected ? t("connectedTo", profile) : t("notConnected")}
			</RowNote>
			{(connection?.profiles ?? []).map((entry) => (
				<Stack data-web-connection-state={entry.profile} data-state={entry.state} gap="xxSmall" key={entry.profile}>
					<RowNote>{t("profileState", entry.profile, t(STATE_LABELS[entry.state]))}</RowNote>
					{entry.message === "" ? null : <ErrorLine text={entry.message} />}
				</Stack>
			))}
			{connectionError === undefined ? null : <ErrorLine text={connectionError} />}
			{!editing ? null : (
				<>
					{profilesLoading && profiles === undefined ? <RowNote>{t("profilesWorking")}</RowNote> : null}
					{profilesError === undefined ? null : <ErrorLine text={profilesError} />}
					{profiles?.problem === null || profiles === undefined ? null : <ErrorLine text={profiles.problem} />}
					{profiles !== undefined && profiles.problem === null && choices.length === 0 ? (
						<RowNote data={{ "data-web-profiles-none": "" }}>{t("profilesNone")}</RowNote>
					) : null}
					{suggested.length === 0 ? null : (
						<RowNote data={{ "data-web-profiles-suggested": suggested.join(",") }}>
							{t("suggestedNote", suggested.join(", "))}
						</RowNote>
					)}
					{profiles !== undefined && !profiles.canConnect ? (
						<RowNote data={{ "data-web-profiles-machine": "" }}>{t("connectNeedsMachine")}</RowNote>
					) : null}
					{!connected && profiles !== undefined && suggested.length === 0 && choices.length > 0 ? (
						<RowNote>{t("pickProfileNote")}</RowNote>
					) : null}
					{choices.length === 0 ? null : (
						<RowList data={{ "data-web-profiles": "" }}>
							<Radio.Group
								aria-label={t("profileLabel")}
								disabled={pending}
								onValueChange={(value) => {
									if (typeof value === "string" && (value !== profile || !connected)) onPick?.(value);
								}}
								value={connected ? profile : ""}
							>
								<Stack gap="xxSmall">
									{choices.map((name) => (
										<SelectionControlAndLabel
											control={
												<Radio.Root data-web-profile={name} value={name}>
													<Radio.Indicator />
												</Radio.Root>
											}
											key={name}
										>
											{suggested.includes(name) ? t("profileSuggested", name) : name}
										</SelectionControlAndLabel>
									))}
								</Stack>
							</Radio.Group>
						</RowList>
					)}
					{!connected && profile !== "" && onDisconnect !== undefined ? (
						<RowList>
							<ActionRow
								data={{ "data-web-connect": "" }}
								disabled={pending}
								label={t("connect")}
								onChoose={() => onPick?.(profile)}
							/>
						</RowList>
					) : null}
					{connected && onDisconnect !== undefined ? (
						<RowList>
							<ActionRow
								data={{ "data-web-disconnect": "" }}
								disabled={pending}
								label={t("disconnect")}
								onChoose={onDisconnect}
							/>
						</RowList>
					) : null}
					<ErrorLine text={error} />
				</>
			)}
		</Stack>
	);
}
