// The settings page: the Settings part of `hermes-bridge.settings` on a place's Settings face.
// It reads the thing through its Read tick (fields, created names) and, for people with Edit, the change log and the
// page's own data (`profiles`, `skillsOf`, `connection`). Everything a person changes goes through `set`, `approve`,
// `reject`, `undo` and `removeCreated`; a reader without Edit, or a read-only face, sees the values and no control.

import { Stack } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	RowHeading,
	type ThingSettingsProps,
	useAction,
	useErrorText,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useEffect, useState } from "react";
import type { CreatedEntry, ListedSkill, RecordedConversation, Settings, SettingsKind } from "../contract.ts";
import { messages } from "../messages.ts";
import { ChangesSection } from "./changes.tsx";
import { ConnectionSection } from "./connection.tsx";
import { ModeSection } from "./mode.tsx";
import {
	type ConnectionsData,
	listedReadOnly,
	listedWith,
	type ProfileListData,
	sameListed,
	toggledTools,
	usedProfiles,
} from "./model.ts";
import { NoticeCloser } from "./notice.tsx";
import { ProviderToolsSection } from "./provider-tools.tsx";
import { RecordingSection } from "./recording.tsx";
import { ReviewModelSection } from "./review-model.tsx";
import { type SkillGroupState, SkillsSection } from "./skills.tsx";

/** What the Settings part reads of its thing: the fields and the created names (what every reader has). */
export const SETTINGS_READ = [
	"backend",
	"mode",
	"profile",
	"skills",
	"providerTools",
	"reviewModel",
	"record",
	"created",
] as const;

/** The Settings part of the Hermes bridge's settings thing. */
export function SettingsPart({
	workspace,
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof SettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const errorText = useErrorText();
	const { backend, mode, profile, skills, providerTools, reviewModel, record, created } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const changes = useWatch(edit?.changes);
	const offered = useSessionModels(workspace, "new");

	const [profiles, setProfiles] = useState<ProfileListData | undefined>();
	const [profilesError, setProfilesError] = useState<unknown>();
	const [profilesLoading, setProfilesLoading] = useState(false);
	const [connection, setConnection] = useState<ConnectionsData | undefined>();
	const [connectionError, setConnectionError] = useState<unknown>();
	const [groups, setGroups] = useState<ReadonlyMap<string, SkillGroupState>>(new Map());
	const [extra, setExtra] = useState<readonly string[]>([]);
	const [search, setSearch] = useState("");
	const [draftListed, setDraftListed] = useState<ListedSkill[] | undefined>();

	const connectionAction = useAction(edit);
	const modeAction = useAction(edit);
	const skillsAction = useAction(edit);
	const toolsAction = useAction(edit);
	const modelAction = useAction(edit);
	const changesAction = useAction(edit);
	const recordAction = useAction(edit);
	const [recorded, setRecorded] = useState<readonly RecordedConversation[] | undefined>();
	const [recordedError, setRecordedError] = useState<unknown>();
	const [reads, setReads] = useState(0);

	// What was recorded here: read while Edit is held, and again after a deletion or a switch.
	const recordedKey = `${record}|${reads}`;
	useEffect(() => {
		if (edit === undefined || recordedKey === "") return;
		let alive = true;
		edit.recorded({}, BACKGROUND_CONTEXT).then(
			(value) => {
				if (!alive) return;
				setRecorded(value);
				setRecordedError(undefined);
			},
			(error: unknown) => {
				if (alive) setRecordedError(error);
			},
		);
		return () => {
			alive = false;
		};
	}, [edit, recordedKey]);

	// The profiles on the server's machine: read once while Edit is held.
	useEffect(() => {
		if (edit === undefined) return;
		let alive = true;
		setProfilesLoading(true);
		edit.profiles(BACKGROUND_CONTEXT).then(
			(value) => {
				if (!alive) return;
				setProfiles(value);
				setProfilesError(undefined);
				setProfilesLoading(false);
			},
			(error: unknown) => {
				if (!alive) return;
				setProfilesError(error);
				setProfilesLoading(false);
			},
		);
		return () => {
			alive = false;
		};
	}, [edit]);

	// The connection state of each used profile and the provider's tools: read again when a profile joins or leaves.
	const connected = backend === "hermes" && profile !== "";
	const choose = skills?.choose ?? "listed";
	const usedKey =
		backend === undefined || profile === undefined || skills === undefined || created === undefined
			? ""
			: `${backend}|${choose}|${usedProfiles({ profile, skills }, created).join(",")}`;
	useEffect(() => {
		if (edit === undefined || usedKey === "") return;
		let alive = true;
		edit.connection(BACKGROUND_CONTEXT).then(
			(value) => {
				if (!alive) return;
				setConnection(value);
				setConnectionError(undefined);
			},
			(error: unknown) => {
				if (alive) setConnectionError(error);
			},
		);
		return () => {
			alive = false;
		};
	}, [edit, usedKey]);

	// The skills of the profiles the picker shows.
	const wanted = !connected
		? []
		: [
				...new Set(
					[
						profile,
						...(skills?.listed ?? []).map((entry) => entry.profile),
						...(created ?? []).map((entry) => entry.profile),
						...extra,
					].filter((name) => name !== ""),
				),
			];
	const wantedKey = wanted.join("\n");
	useEffect(() => {
		if (edit === undefined || wantedKey === "") {
			setGroups(new Map());
			return;
		}
		const names = wantedKey.split("\n");
		let alive = true;
		setGroups(new Map(names.map((name): readonly [string, SkillGroupState] => [name, { kind: "loading" }])));
		void Promise.all(
			names.map(async (name): Promise<readonly [string, SkillGroupState]> => {
				try {
					const answer = await edit.skillsOf({ profile: name }, BACKGROUND_CONTEXT);
					return [
						name,
						answer.ok ? { kind: "ready", skills: answer.skills } : { kind: "failed", error: answer.message },
					];
				} catch (error) {
					return [name, { kind: "failed", error: errorText(error) }];
				}
			}),
		).then((entries) => {
			if (alive) setGroups(new Map(entries));
		});
		return () => {
			alive = false;
		};
	}, [edit, wantedKey, errorText]);

	// A tick sent shows until the server's list is the one sent.
	useEffect(() => {
		if (draftListed !== undefined && sameListed(draftListed, skills?.listed ?? [])) setDraftListed(undefined);
	}, [draftListed, skills]);

	if (
		backend === undefined ||
		mode === undefined ||
		profile === undefined ||
		skills === undefined ||
		providerTools === undefined ||
		reviewModel === undefined ||
		record === undefined ||
		created === undefined
	) {
		return null;
	}

	const listed = draftListed ?? skills.listed;
	const modelRows = offered.kind === "ready" ? offered.rows : undefined;
	const modelsError =
		offered.kind === "failed" ? offered.error : offered.kind === "unavailable" ? offered.why : undefined;

	const connect = (name: string) => {
		void connectionAction.overlap((ctx) => edit!.set({ backend: "hermes", profile: name }, ctx));
	};
	const disconnect = () => {
		void connectionAction.overlap((ctx) => edit!.set({ backend: "off" }, ctx));
	};
	const pickMode = (next: Settings["mode"]) => {
		void modeAction.overlap((ctx) => edit!.set({ mode: next }, ctx));
	};
	// Switching between all and listed keeps the entries (and their read-only flags).
	const pickSkills = (next: Settings["skills"]["choose"]) => {
		void skillsAction.overlap((ctx) => edit!.set({ skills: { choose: next, listed } }, ctx));
	};
	const sendListed = (next: ListedSkill[]) => {
		setDraftListed(next);
		void skillsAction
			.overlap((ctx) => edit!.set({ skills: { choose, listed: next } }, ctx))
			.then((result) => {
				if (result.kind === "failed") setDraftListed((now) => (now === next ? undefined : now));
			});
	};
	const toggleSkill = (profileName: string, name: string, on: boolean) => {
		sendListed(listedWith(listed, profileName, name, on));
	};
	const toggleReadOnly = (profileName: string, name: string, on: boolean) => {
		sendListed(listedReadOnly(listed, profileName, name, on));
	};
	const removeCreated = (entry: CreatedEntry) => {
		void skillsAction.overlap((ctx) => edit!.removeCreated({ name: entry.name, profile: entry.profile }, ctx));
	};
	const browse = (name: string) => {
		setExtra((before) => (before.includes(name) ? before : [...before, name]));
	};
	const toggleTool = (name: string, on: boolean) => {
		const next = toggledTools(connection?.providerTools ?? [], providerTools, mode, name, on);
		void toolsAction.overlap((ctx) => edit!.set({ providerTools: next }, ctx));
	};
	const useDefaultTools = () => {
		void toolsAction.overlap((ctx) => edit!.set({ providerTools: null }, ctx));
	};
	const pickModel = (choice: ModelChoice) => {
		void modelAction.overlap((ctx) => edit!.set({ reviewModel: choice }, ctx));
	};
	const pickConversationModel = () => {
		void modelAction.overlap((ctx) => edit!.set({ reviewModel: null }, ctx));
	};
	const switchRecording = (on: boolean) => {
		void recordAction.overlap((ctx) => edit!.set({ record: on }, ctx));
	};
	const deleteRecorded = (row: RecordedConversation | undefined) => {
		const only =
			row === undefined
				? {}
				: { only: { profile: row.profile, session: row.session, conversation: row.conversation } };
		void recordAction.run((ctx) => edit!.deleteRecorded(only, ctx)).then(() => setReads((before) => before + 1));
	};
	const approve = (id: string) => {
		void changesAction.run((ctx) => edit!.approve({ id }, ctx));
	};
	const reject = (id: string) => {
		void changesAction.run((ctx) => edit!.reject({ id }, ctx));
	};
	const undo = (id: string) => {
		void changesAction.run((ctx) => edit!.undo({ id }, ctx));
	};

	return (
		<Stack align="stretch" data-web-settings="" gap="small">
			<RowHeading>{t("connectionHeading")}</RowHeading>
			<ConnectionSection
				backend={backend}
				connection={connection}
				connectionError={connectionError === undefined ? undefined : errorText(connectionError)}
				error={connectionAction.error}
				onDisconnect={edit === undefined ? undefined : disconnect}
				onPick={edit === undefined ? undefined : connect}
				pending={connectionAction.pending}
				profile={profile}
				profiles={profiles}
				profilesError={profilesError === undefined ? undefined : errorText(profilesError)}
				profilesLoading={profilesLoading}
			/>
			<RowHeading>{t("modeHeading")}</RowHeading>
			<ModeSection
				error={modeAction.error}
				mode={mode}
				onPick={edit === undefined ? undefined : pickMode}
				pending={modeAction.pending}
			/>
			<RowHeading>{t("skillsHeading")}</RowHeading>
			<SkillsSection
				canConnect={profiles?.canConnect ?? false}
				choose={choose}
				connected={connected}
				created={created}
				error={skillsAction.error}
				extra={extra}
				groups={groups}
				listed={listed}
				main={profile}
				onBrowse={edit === undefined ? undefined : browse}
				onChoose={edit === undefined ? undefined : pickSkills}
				onReadOnly={edit === undefined ? undefined : toggleReadOnly}
				onRemoveCreated={edit === undefined ? undefined : removeCreated}
				onSearch={setSearch}
				onToggle={edit === undefined ? undefined : toggleSkill}
				pending={skillsAction.pending}
				profiles={profiles?.profiles ?? []}
				search={search}
			/>
			<RowHeading>{t("providerToolsHeading")}</RowHeading>
			<ProviderToolsSection
				error={toolsAction.error}
				onDefaults={edit === undefined ? undefined : useDefaultTools}
				onToggle={edit === undefined ? undefined : toggleTool}
				pending={toolsAction.pending}
				mode={mode}
				setting={providerTools}
				tools={connection?.providerTools}
			/>
			<RowHeading>{t("recordHeading")}</RowHeading>
			<RecordingSection
				error={recordAction.error ?? (recordedError === undefined ? undefined : errorText(recordedError))}
				mode={mode}
				on={record}
				onDelete={edit === undefined ? undefined : deleteRecorded}
				onSwitch={edit === undefined ? undefined : switchRecording}
				pending={recordAction.pending}
				recorded={recorded}
			/>
			<RowHeading>{t("reviewModelHeading")}</RowHeading>
			<ReviewModelSection
				error={modelAction.error}
				models={modelRows}
				modelsError={modelsError}
				onChange={edit === undefined ? undefined : pickModel}
				onNone={edit === undefined ? undefined : pickConversationModel}
				value={reviewModel}
			/>
			<ChangesSection
				changes={changes}
				error={changesAction.error}
				onApprove={edit === undefined ? undefined : approve}
				onReject={edit === undefined ? undefined : reject}
				onUndo={edit === undefined ? undefined : undo}
				pending={changesAction.pending}
			/>
			<NoticeCloser thing={thing} />
		</Stack>
	);
}
