// Where a link in a project's Markdown goes: a place of the project's view (a spec, a change at its tab, PLAN.md), or a
// file beside it. Pure, with no React, so the page and its tests agree on one answer.

import type { Project } from "./contract.ts";
import type { ClassifiedLink } from "./plan/index.ts";
import { classifyLink } from "./plan/index.ts";
import type { SpotValue } from "./spot.ts";

/** Where a local link goes: a place in the project's view, or a file to open beside it. */
export type ResolvedLink =
	| { readonly kind: "spot"; readonly spot: SpotValue }
	| { readonly kind: "file"; readonly path: string };

/**
 * Where `href`, written in the document at the absolute path `from`, goes in `project`; `undefined`: it opens nothing
 * here (a web address, an anchor, or a file nothing opens).
 */
export function resolveLink(href: string, from: string, project: Project): ResolvedLink | undefined {
	const place = documentPlace(from, project);
	const found = classifyLink(href, place.path === "" ? null : place.path);
	switch (found.kind) {
		case "spec":
			return { kind: "spot", spot: { list: "specs", item: found.cap } };
		case "change":
			return { kind: "spot", spot: changeSpot(found, project) };
		case "raw":
			return { kind: "spot", spot: { list: "plan", item: "PLAN.md" } };
		case "doc":
			return { kind: "file", path: `${place.root === "" ? project.main : place.root}/${found.path}` };
		default:
			return undefined;
	}
}

/** The checkout `from` is in, and the document's path from that checkout's root (where the project's paths start). */
function documentPlace(from: string, project: Project): { readonly root: string; readonly path: string } {
	const roots = [project.root, project.main, ...project.changes.map(({ root }) => root)]
		.map((root) => root.replace(/\/+$/, ""))
		.filter((root) => root !== "")
		.sort((a, b) => b.length - a.length);
	for (const root of roots) {
		if (from === root) return { root, path: "" };
		if (from.startsWith(`${root}/`)) return { root, path: from.slice(root.length + 1) };
	}
	if (!from.startsWith("/")) return { root: "", path: from };
	// A checkout the project doesn't name (one gone or not read): its openspec folder is the mark of the root.
	const at = from.lastIndexOf("/openspec/");
	if (at >= 0) return { root: from.slice(0, at), path: from.slice(at + 1) };
	const cut = from.lastIndexOf("/");
	return { root: from.slice(0, cut), path: from.slice(cut + 1) };
}

/** The change tab a link's file names, in the list the project actually holds it in. */
function changeSpot(found: Extract<ClassifiedLink, { kind: "change" }>, project: Project): SpotValue {
	const tab = found.tab === undefined ? {} : { part: found.tab };
	const open = project.changes.find(({ name }) => name === found.id);
	if (found.archived) {
		const old = project.archived.find(({ id }) => id === found.id);
		if (old !== undefined) return { list: "archived", item: old.id, ...tab };
	}
	if (open !== undefined) return { list: "active", item: open.name, ...tab };
	// An open link may name a change archived since, by its folder's id or by the change's own name.
	const old = found.archived
		? undefined
		: (project.archived.find(({ id }) => id === found.id) ?? project.archived.find(({ name }) => name === found.id));
	if (old !== undefined) return { list: "archived", item: old.id, ...tab };
	// Not in the project now: its path still says which list it belongs to.
	return { list: found.archived ? "archived" : "active", item: found.id, ...tab };
}
