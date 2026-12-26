// Links inside a project's Markdown: Elanor draws a local link as plain text, so here one is a button that opens what it
// names: a spec, a change (open or archived, at the tab its file names), PLAN.md, or another file beside the view.

import {
	Markdown,
	type MarkdownComponents,
	type MarkdownLinkProps,
	type MarkdownTasks,
	markdownComponents,
} from "@earendil-works/elanor-markdown/react";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import type { Project } from "./contract.ts";
import { resolveLink } from "./link-target.ts";
import styles from "./openspec.module.css";
import type { SpotValue } from "./spot.ts";

export { type ResolvedLink, resolveLink } from "./link-target.ts";

/** What `LinkScope` gives every `LinkedMarkdown` below it. */
export type LinkScopeProps = {
	readonly project: Project;
	readonly go: (spot: SpotValue) => void;
	readonly onFile?: (path: string) => void;
	readonly children: ReactNode;
};

/** Where the links of the Markdown inside a `LinkScope` go. */
type Scope = {
	readonly project: Project;
	readonly go: (spot: SpotValue) => void;
	readonly onFile?: (path: string) => void;
};

const Scope = createContext<Scope | undefined>(undefined);
const From = createContext("");

/** What the Markdown around a link is: the project's view, and the document holding the text. */
export function LinkScope({ project, go, onFile, children }: LinkScopeProps) {
	const value = useMemo<Scope>(
		() => ({ project, go, ...(onFile === undefined ? {} : { onFile }) }),
		[project, go, onFile],
	);
	return <Scope.Provider value={value}>{children}</Scope.Provider>;
}

/** Task boxes in a file show what the file says: the view only reads it. */
const AS_WRITTEN: MarkdownTasks = { ticked: new Map(), onChange: () => {} };

/** `text` as Markdown, its links resolving against `from`, the absolute path of the document it came from. */
export function LinkedMarkdown({ text, from }: { readonly text: string; readonly from: string }) {
	return (
		<From.Provider value={from}>
			<Markdown components={COMPONENTS} tasks={AS_WRITTEN} text={text} />
		</From.Provider>
	);
}

/** Elanor's own link drawing, for web addresses. */
const ElanorLink = markdownComponents.link;

/** A link: a web one as Elanor draws it, a local one as a button when it opens something here, else plain text. */
function MarkdownLink(props: MarkdownLinkProps) {
	const scope = useContext(Scope);
	const from = useContext(From);
	const { target, title, children } = props;
	if (target.kind !== "local") return <ElanorLink {...props} />;
	const found = scope === undefined ? undefined : resolveLink(target.raw, from, scope.project);
	if (found === undefined || (found.kind === "file" && scope?.onFile === undefined)) return <>{children}</>;
	const open = () => {
		if (found.kind === "spot") scope?.go(found.spot);
		else scope?.onFile?.(found.path);
	};
	return (
		<button
			className={styles.link}
			data-openspec-link={target.raw}
			onClick={open}
			title={title ?? undefined}
			type="button"
		>
			{children}
		</button>
	);
}

/** Defined once: a new `components` object renders every block of every text again. */
const COMPONENTS: Partial<MarkdownComponents> = { link: MarkdownLink };
