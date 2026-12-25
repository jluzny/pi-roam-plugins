// The Memory app page: browse maki memory folders, list notes flat or
// grouped (remembered), open a note, edit and save it, or delete it.

import { Button, Container, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, oneOf, Translations } from "@earendil-works/pi-roam/v1";
import {
	type AppProps,
	appView,
	ErrorLine,
	MemoryIcon,
	NotAvailable,
	type RouteShape,
	useAction,
	useHeld,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { MemoryApp, MemoryLibrary, type NoteRow } from "./contract.ts";
import { messages } from "./messages.ts";

type ViewMode = "flat" | "grouped";

// A web plugin maker's pageSlot names the slot `<plugin>.<short>`.
import { plugin as webPlugin } from "@earendil-works/pi-roam/v1/web";

const memoryWeb = webPlugin("maki.memory");
const ViewSlot = memoryWeb.pageSlot<ViewMode>("view", {
	initial: "flat",
	stored: { version: 1, schema: oneOf("flat", "grouped") },
});

const memoryRoute: RouteShape<undefined> = {
	parse: (segments) => ({ value: undefined, inner: segments }),
	format: () => [],
};

function formatSize(bytes: number): string {
	return bytes < 1024 ? `${bytes}B` : `${(bytes / 1024).toFixed(1)}K`;
}

function grouped(notes: readonly NoteRow[]): Array<{ tag: string; notes: NoteRow[] }> {
	const map = new Map<string, NoteRow[]>();
	for (const note of notes) {
		for (const tag of note.tags) {
			const list = map.get(tag);
			if (list) list.push(note);
			else map.set(tag, [note]);
		}
	}
	return [...map.entries()]
		.map(([tag, rows]) => ({ tag, notes: rows }))
		.sort((a, b) => (a.notes.length === b.notes.length ? (a.tag < b.tag ? -1 : 1) : b.notes.length - a.notes.length));
}

export function MemoryAppView(_props: AppProps<undefined>) {
	const { t } = useMessages(messages);
	const [view, setView] = usePageSlot(ViewSlot);
	const hold = useHeld(MemoryLibrary, {}, ["projects"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const loadAction = useAction(held);
	const saveAction = useAction(held);
	const deleteAction = useAction(held);

	const [project, setProject] = useState<string | undefined>(undefined);
	const [notes, setNotes] = useState<NoteRow[] | undefined>(undefined);
	const [warnings, setWarnings] = useState<string[]>([]);
	const [openPath, setOpenPath] = useState<string | undefined>(undefined);
	const [draft, setDraft] = useState<string>("");

	if (hold.kind === "loading") {
		return (
			<Container>
				<Text data-memory-loading="">{t("loading")}</Text>
			</Container>
		);
	}
	if (hold.kind === "unavailable") {
		return (
			<Container>
				<NotAvailable />
			</Container>
		);
	}
	if (hold.kind === "failed") {
		return (
			<Container>
				<ErrorLine text={hold.error} />
			</Container>
		);
	}
	const library = hold.held;
	const projects = library.data.projects;

	const openProject = async (name: string) => {
		const result = await loadAction.run((ctx) => library.plain.notes({ project: name }, ctx));
		if (result.kind !== "done") return;
		setProject(name);
		setNotes(result.value.notes);
		setWarnings(result.value.warnings);
		setOpenPath(undefined);
		setDraft("");
	};

	const back = () => {
		if (openPath === undefined) setProject(undefined);
		setOpenPath(undefined);
		setDraft("");
	};

	const openNote = async (name: string) => {
		if (project === undefined) return;
		const result = await loadAction.run((ctx) => library.plain.read({ project, path: name }, ctx));
		if (result.kind !== "done") return;
		setOpenPath(name);
		setDraft(result.value.content);
	};

	const save = async () => {
		if (project === undefined || openPath === undefined) return;
		const result = await saveAction.run((ctx) =>
			library.plain.save({ project, path: openPath, content: draft }, ctx),
		);
		if (result.kind !== "done") return;
		setNotes(result.value.notes);
		setWarnings(result.value.warnings);
		setOpenPath(undefined);
		setDraft("");
	};

	const remove = async () => {
		if (project === undefined || openPath === undefined) return;
		const result = await deleteAction.run((ctx) => library.plain.remove({ project, path: openPath }, ctx));
		if (result.kind !== "done") return;
		setNotes(result.value.notes);
		setWarnings(result.value.warnings);
		setOpenPath(undefined);
		setDraft("");
	};

	const error = loadAction.error ?? saveAction.error ?? deleteAction.error;

	if (project === undefined) {
		return (
			<Container>
				<Stack data-memory-app="" gap="medium">
					<Text data-memory-heading="">{t("projects")}</Text>
					<ErrorLine text={error} />
					{projects.length === 0 ? (
						<Text data-memory-empty="">{t("noProjects")}</Text>
					) : (
						<Stack gap="small">
							{projects.map((row) => (
								<Stack direction="row" gap="small" key={row.project}>
									<Button
										data-memory-project={row.project}
										hierarchy="tertiary"
										onClick={() => void openProject(row.project)}
									>
										{row.project}
									</Button>
									<Text>{row.notes}</Text>
								</Stack>
							))}
						</Stack>
					)}
				</Stack>
			</Container>
		);
	}

	const rows = notes ?? [];
	const shownGroups = grouped(rows);

	return (
		<Container>
			<Stack data-memory-app="" gap="medium">
				<Stack direction="row" gap="small">
					<Button data-memory-back="" hierarchy="tertiary" onClick={back}>
						{t("back")}
					</Button>
					<Text data-memory-heading="">{project}</Text>
				</Stack>
				<Stack direction="row" gap="small">
					<Button
						aria-pressed={view === "flat"}
						data-memory-view="flat"
						hierarchy={view === "flat" ? "secondary" : "tertiary"}
						onClick={() => setView("flat")}
					>
						{t("flat")}
					</Button>
					<Button
						aria-pressed={view === "grouped"}
						data-memory-view="grouped"
						hierarchy={view === "grouped" ? "secondary" : "tertiary"}
						onClick={() => setView("grouped")}
					>
						{t("grouped")}
					</Button>
				</Stack>
				<ErrorLine text={error} />
				{warnings.length > 0 ? <Text data-memory-warnings="">{warnings.join("\n")}</Text> : null}
				{openPath !== undefined ? (
					<Stack data-memory-editor-view="" gap="small">
						<Text data-memory-open-path="">{openPath}</Text>
						<TextArea
							aria-label={t("noteContent")}
							data-memory-editor=""
							monospace
							onValueChange={setDraft}
							value={draft}
						/>
						<Stack direction="row" gap="small">
							<Button
								data-memory-save=""
								disabled={saveAction.pending}
								onClick={() => void save()}
								pending={saveAction.pending}
							>
								{t("save")}
							</Button>
							<Button hierarchy="tertiary" onClick={back}>
								{t("cancel")}
							</Button>
							<Button
								data-memory-delete=""
								disabled={deleteAction.pending}
								onClick={() => void remove()}
								pending={deleteAction.pending}
								semantic="negative"
							>
								{t("delete")}
							</Button>
						</Stack>
					</Stack>
				) : rows.length === 0 ? (
					<Text data-memory-empty="">{t("noNotes")}</Text>
				) : view === "flat" ? (
					<Stack data-memory-list="flat" gap="small">
						{rows.map((note) => (
							<Stack direction="row" gap="small" key={note.name}>
								<Button
									data-memory-note={note.name}
									hierarchy="tertiary"
									onClick={() => void openNote(note.name)}
								>
									{note.name}
								</Button>
								<Text data-memory-tags="">{note.tags.length > 0 ? note.tags.join(", ") : t("noTags")}</Text>
								<Text data-memory-size="">{formatSize(note.size)}</Text>
							</Stack>
						))}
					</Stack>
				) : (
					<Stack data-memory-list="grouped" gap="small">
						{shownGroups.map((group) => (
							<Stack data-memory-group={group.tag} gap="small" key={group.tag}>
								<Text data-memory-group-heading="">
									{group.tag} ({group.notes.length})
								</Text>
								{group.notes.map((note) => (
									<Stack direction="row" gap="small" key={`${group.tag}:${note.name}`}>
										<Button
											data-memory-note={note.name}
											hierarchy="tertiary"
											onClick={() => void openNote(note.name)}
										>
											{note.name}
										</Button>
										<Text data-memory-size="">{formatSize(note.size)}</Text>
									</Stack>
								))}
							</Stack>
						))}
					</Stack>
				)}
			</Stack>
		</Container>
	);
}

export default defineFacet((_host, self) => {
	appView(self, {
		id: MemoryApp,
		title: messages.message("appTitle"),
		icon: MemoryIcon,
		component: MemoryAppView,
		route: memoryRoute,
	});
	self.contribute(Translations, messages.translations);
});
