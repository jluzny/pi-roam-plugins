// The owners' "This Pi → Web tools API keys" row and its sheet: each provider's key status (saved in Pi's vault, the
// login shell's variable, or not set), a masked field to save a key into the vault, and Clear for a saved one. A key
// typed goes only to the server's `WebKeyAdmin.save`, which encrypts it into Pi's vault; no key is ever shown back.

import { Button, Form, Stack } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	InputRow,
	KeyIcon,
	RowNote,
	RowSheet,
	useAction,
	useHeld,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { messages } from "./messages.ts";
import { type KeyStatus, type KeysStatus, type ProviderName, WebKeyAdmin } from "./own.ts";

/** `WebKeyAdmin` has no followed member: its methods only. */
const NOTHING_READ = [] as const;

/** What the row and its sheet call on `WebKeyAdmin` (the plain access). */
type KeysAccess = {
	readonly status: (args: object, context: Context) => Promise<KeysStatus>;
	readonly save: (
		args: {
			readonly provider: ProviderName;
			readonly value: string;
		},
		context: Context,
	) => Promise<KeysStatus>;
	readonly clear: (args: { readonly provider: ProviderName }, context: Context) => Promise<KeysStatus>;
};

/** The "This Pi → Web tools API keys" row: owners open a sheet to save or clear each provider's key. */
export function WebKeysSettingRow() {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const hold = useHeld(WebKeyAdmin, {}, NOTHING_READ);
	const admin = hold.kind === "ready" ? (hold.held.plain as KeysAccess) : undefined;
	const reading = useAction();
	const [status, setStatus] = useState<KeysStatus>();
	useEffect(() => {
		if (admin === undefined) return;
		let current = true;
		void reading
			.overlap((ctx) => admin.status({}, ctx))
			.then((answer) => {
				if (current && answer.kind === "done") setStatus(answer.value);
			});
		return () => {
			current = false;
		};
	}, [admin, reading.overlap]);
	const set = status === undefined ? undefined : status.keys.filter((key) => key.source !== "none").length;
	return (
		<>
			<ValueRow
				data={{ "data-web-tools-keys": "" }}
				Icon={KeyIcon}
				label={t("keys")}
				onChoose={admin === undefined ? undefined : () => setOpen(true)}
				value={set === undefined ? undefined : t("keysRowValue", set)}
			/>
			{open && admin !== undefined ? (
				<RowSheet Icon={KeyIcon} line={null} onClose={() => setOpen(false)} title={t("keys")}>
					{() => <KeysSheet admin={admin} onStatus={setStatus} />}
				</RowSheet>
			) : null}
		</>
	);
}

/** The sheet: each provider's status and a masked field to save or clear its key. */
function KeysSheet({
	admin,
	onStatus,
}: {
	readonly admin: KeysAccess;
	readonly onStatus: (status: KeysStatus) => void;
}) {
	const { t } = useMessages(messages);
	const reading = useAction();
	const [status, setStatus] = useState<KeysStatus>();
	useEffect(() => {
		let current = true;
		void reading
			.overlap((ctx) => admin.status({}, ctx))
			.then((answer) => {
				if (current && answer.kind === "done") {
					setStatus(answer.value);
					onStatus(answer.value);
				}
			});
		return () => {
			current = false;
		};
	}, [admin, reading.overlap, onStatus]);
	const update = (next: KeysStatus) => {
		setStatus(next);
		onStatus(next);
	};
	if (reading.error !== undefined && status === undefined) return <ErrorLine text={reading.error} />;
	if (status === undefined) return <RowNote>{t("loading")}</RowNote>;
	return (
		<Stack align="stretch" gap="small" data-web-tools-keys-sheet="">
			<RowNote>{t("keysNote")}</RowNote>
			{status.keys.map((key) => (
				<KeyField key={key.provider} admin={admin} onStatus={update} status={key} />
			))}
		</Stack>
	);
}

/** One provider's key: its state, a masked field for a new key and Save, and Clear for a saved one. */
function KeyField({
	admin,
	status,
	onStatus,
}: {
	readonly admin: KeysAccess;
	readonly status: KeyStatus;
	readonly onStatus: (status: KeysStatus) => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [draft, setDraft] = useState("");
	const label = status.provider === "tavily" ? t("keyTavily") : t("keyExa");
	const description =
		status.source === "vault"
			? t("keyFromVault")
			: status.source === "shell"
				? t("keyFromShell", status.variable)
				: t("keyNotSet");
	const typed = draft.trim();
	const save = async () => {
		if (typed === "" || action.pending) return;
		const sent = typed;
		const done = await action.run((ctx) => admin.save({ provider: status.provider, value: sent }, ctx));
		if (done.kind === "done") {
			setDraft((now) => (now.trim() === sent ? "" : now));
			onStatus(done.value);
		}
	};
	const clear = async () => {
		if (action.pending) return;
		const done = await action.run((ctx) => admin.clear({ provider: status.provider }, ctx));
		if (done.kind === "done") onStatus(done.value);
	};
	return (
		<Form aria-label={label} onFormSubmit={() => void save()}>
			<Stack align="stretch" gap="xSmall">
				<InputRow
					data={{ [`data-web-tools-key-${status.provider}`]: "" }}
					description={description}
					label={label}
					onChange={setDraft}
					placeholder={status.provider === "tavily" ? t("keyPlaceholderTavily") : t("keyPlaceholderExa")}
					secret
					value={draft}
				/>
				<Stack align="end" gap="small">
					{status.source === "vault" ? (
						<Button hierarchy="secondary" onClick={() => void clear()} pending={action.pending}>
							{t("clearKey")}
						</Button>
					) : null}
					<Button type="submit" disabled={typed === ""} pending={action.pending}>
						{t("saveKey")}
					</Button>
				</Stack>
				<ErrorLine text={action.error} />
			</Stack>
		</Form>
	);
}
