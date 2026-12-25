// The memory helpers ported from maki's plugins/memory/tests/spec.lua, plus
// symlink escape, git root/worktree and project isolation.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
	CAP_HINT_NARROW,
	CAP_HINT_REWRITE,
	capReadOutput,
	checkReplaceGate,
	detailParts,
	encodeFrontmatter,
	executeMemory,
	findGitRoot,
	fnv1a64,
	formatReadEntry,
	formatRejected,
	formatSize,
	formatTagLineFromGroups,
	groupByTag,
	MAX_FILE_BYTES,
	MAX_TAGS,
	MemoryStore,
	NO_MEMORIES_MSG,
	NOT_ON_THIS_DEVICE,
	NodeFs,
	normalizeTag,
	normalizeTags,
	parseFrontmatter,
	projectId,
	projectMemoryDir,
	resolveMemoryForLocation,
	safeResolve,
	tagsForFile,
	takeFrontmatter,
	validateInput,
	validateWriteSize,
	validateWriteTags,
} from "../plugin/memory.ts";

function contentOf(read: { ok: boolean; content?: string }): string {
	assert.ok(read.content !== undefined);
	return read.content;
}

const temps: string[] = [];
function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "maki-memory-test-"));
	temps.push(dir);
	return dir;
}
function cleanup(dir: string): void {
	rmSync(dir, { recursive: true, force: true });
}
function tmpCase(fn: (dir: string) => void): () => void {
	return () => {
		const dir = tmp();
		try {
			fn(dir);
		} finally {
			cleanup(dir);
		}
	};
}

after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function writeMem(dir: string, name: string, tags: readonly string[], body: string): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, name), encodeFrontmatter(tags) + body);
}

const FULL_CTX = { output_mode: () => "full" };
const _NO_CTX = null;

const failures: string[] = [];
function caseRun(name: string, fn: () => void): void {
	it(name, () => {
		try {
			fn();
		} catch (error) {
			failures.push(name);
			throw error;
		}
	});
}

it("fnv1a_known_vectors", () => {
	const vectors: Array<[string, string]> = [
		["", "cbf29ce484222325"],
		["a", "af63dc4c8601ec8c"],
		["/home/user/my-project", "fc6e8b528feefa1c"],
	];
	for (const [input, expected] of vectors) {
		assert.equal(fnv1a64(input), expected, `input: ${JSON.stringify(input)}`);
	}
	const high = fnv1a64("\xff".repeat(64));
	assert.match(high, /^[0-9a-f]{16}$/);
});

describe("safe_resolve", () => {
	it("rejects bad paths", () => {
		const bad: Array<[string | null | undefined, string]> = [
			[null, "required"],
			["", "required"],
			["/etc/passwd", "must be relative"],
			["bad\0path", "must be relative"],
			["..", "traversal"],
			["../escape", "traversal"],
			["a/../../escape", "traversal"],
			["inside/../../../etc/shadow", "traversal"],
			["C:\\foo", "must be relative"],
			["c:foo", "must be relative"],
			["\\escape", "must be relative"],
		];
		for (const [input, expected] of bad) {
			const [, err] = safeResolve("/tmp/mem", input);
			assert.ok(err?.includes(expected), `input ${String(input)} should match ${expected}, got ${String(err)}`);
		}
	});

	it("accepts good paths", () => {
		const good: Array<[string, RegExp]> = [
			["notes.md", /notes\.md/],
			["sub/deep/notes.md", /sub[/\\]deep[/\\]notes\.md/],
			["./notes.md", /notes\.md/],
		];
		for (const [input, pattern] of good) {
			const [resolved, err] = safeResolve("/tmp/mem", input);
			assert.ok(resolved, `input ${input} should be accepted, got ${String(err)}`);
			assert.match(resolved!, pattern);
		}
	});
});

it("project_id", () => {
	const id = projectId("/home/user/my-project");
	assert.match(id, /^my-project-[0-9a-f]+$/);
	assert.equal(id.split("-").at(-1)!.length, 16);
	const rootId = projectId("/");
	assert.match(rootId, /^root-/);
	assert.notEqual(projectId("/home/alice/myapp"), projectId("/home/bob/myapp"));
});

it("format_list_empty_or_missing_says_no_memories", () => {
	tmpCase((dir) => {
		const store = new MemoryStore();
		assert.equal(store.formatList(dir)[0], NO_MEMORIES_MSG);
		assert.equal(store.formatList(`${dir}_missing`)[0], NO_MEMORIES_MSG);
	})();
});

it("format_list_groups_sorted_by_freq_no_bodies", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["rare"], "A body");
		writeMem(dir, "b.md", ["common"], "B");
		writeMem(dir, "c.md", ["common"], "C");
		writeMem(dir, "d.md", ["common"], "D");
		const store = new MemoryStore();
		const [result, err] = store.formatList(dir);
		assert.equal(err, null);
		const commonPos = result!.indexOf("common (3)");
		const rarePos = result!.indexOf("rare (1)");
		assert.ok(commonPos >= 0 && rarePos >= 0 && commonPos < rarePos, "groups sorted by frequency");
		assert.match(result!, / {2}- b\.md \(\d+ bytes\)/);
		assert.ok(!result!.includes("A body"), "index has no bodies");
	})();
});

it("format_list_stem_pseudo_tag", () => {
	tmpCase((dir) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "notes.md"), "no frontmatter");
		const store = new MemoryStore();
		assert.match(store.formatList(dir)[0]!, /notes \(1\)/);
		const [filtered, err] = store.formatList(dir, ["notes"]);
		assert.equal(err, null);
		assert.match(filtered!, /notes\.md \(\d+ bytes\)/);
	})();
});

it("format_list_filters_by_tag_union", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "A");
		writeMem(dir, "b.md", ["sessions"], "B");
		writeMem(dir, "c.md", ["storage"], "C");
		const store = new MemoryStore();
		const [result, err] = store.formatList(dir, ["auth", "sessions"]);
		assert.equal(err, null);
		assert.ok(result!.includes("a.md") && result!.includes("b.md"));
		assert.ok(!result!.includes("c.md"));
		assert.equal(
			store.formatList(dir, ["nope"])[0],
			"no memory files matched any of the given tags; use `list` to see available tags",
		);
	})();
});

it("format_list_invalid_tags", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "A");
		const store = new MemoryStore();
		const [result, err] = store.formatList(dir, ["!!!", "", "  "]);
		assert.equal(result, null);
		assert.ok(err!.includes("no valid tags") && err!.includes("!!!"), err ?? undefined);
		const [partial, perr] = store.formatList(dir, ["auth", "!!!"]);
		assert.equal(perr, null);
		const wpos = partial!.indexOf("warning: ignored invalid tag");
		const bpos = partial!.indexOf("a.md");
		assert.ok(wpos >= 0 && bpos >= 0 && wpos < bpos);
		assert.ok(partial!.includes("!!!"));
	})();
});

it("format_list_prune_advisory_only_unfiltered_over_cap", () => {
	tmpCase((dir) => {
		for (let i = 1; i <= MAX_TAGS + 1; i++) writeMem(dir, `f${i}.md`, [`tag${i}`], `body${i}`);
		const store = new MemoryStore();
		assert.ok(store.formatList(dir)[0]!.includes(`to stay under ${MAX_TAGS} tags`));
		assert.ok(!store.formatList(dir, ["tag1"])[0]!.includes("stay under"));
	})();
});

it("format_list_caps_oversized_output", () => {
	tmpCase((dir) => {
		const stem = "a".repeat(180);
		for (let i = 1; i <= 130; i++) {
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, `${stem}${i}.md`), "x");
		}
		const store = new MemoryStore();
		const result = store.formatList(dir)[0]!;
		assert.ok(Buffer.byteLength(result) <= MAX_FILE_BYTES + 200, "list output stays near the cap");
		assert.ok(result.includes("truncated at"));
		assert.ok(result.includes("filter `list` by `tags`"));
		const complete = store.formatList(dir, null, FULL_CTX)[0]!;
		assert.ok(Buffer.byteLength(complete) > MAX_FILE_BYTES);
		assert.ok(!complete.includes("truncated at"));
		for (let i = 1; i <= 130; i++) assert.ok(complete.includes(`${stem}${i}.md`));
	})();
});

it("format_rejected", () => {
	assert.equal(formatRejected([]), null);
	assert.equal(formatRejected(null), null);
	assert.ok(formatRejected(["bad!tag", ""])!.includes("bad!tag"));
	const w = formatRejected(["x".repeat(200)])!;
	assert.equal(w.length, 64 + 3);
	assert.equal(w.slice(-3), "...");
});

it("normalize_tag", () => {
	assert.equal(normalizeTag("Auth Flow"), "auth_flow");
	assert.equal(normalizeTag("auth-flow"), "auth_flow");
	assert.equal(normalizeTag("  AUTH_FLOW  "), "auth_flow");
	assert.equal(normalizeTag("auth--flow"), "auth_flow");
	assert.equal(normalizeTag("auth!flow"), "auth_flow");
	assert.equal(normalizeTag("a,b"), "a_b");
	assert.equal(normalizeTag(null), null);
	assert.equal(normalizeTag(""), null);
	assert.equal(normalizeTag("   "), null);
	assert.equal(normalizeTag("!?"), null);
	assert.equal(normalizeTag("a".repeat(65)), "a".repeat(64));
	assert.equal(normalizeTag("a".repeat(64)), "a".repeat(64));
});

it("normalize_tags_dedupes_and_reports", () => {
	const out1 = normalizeTags(["Auth Flow", "auth_flow", "Sessions", "", "auth-flow"]);
	assert.equal(out1.normalized.length, 2);
	assert.equal(out1.normalized[0], "auth_flow");
	assert.equal(out1.normalized[1], "sessions");
	assert.equal(out1.rejected.length, 1);
	const out2 = normalizeTags(["valid", "bad!tag", "!", ""]);
	assert.equal(out2.normalized.length, 2);
	assert.equal(out2.normalized[1], "bad_tag");
	assert.equal(out2.rejected.length, 2);
	assert.equal(out2.coerced.length, 1);
	assert.equal(out2.coerced[0], "bad!tag -> bad_tag");
	assert.equal(normalizeTags([]).normalized.length, 0);
});

it("validate_write_size", () => {
	const max = MAX_FILE_BYTES;
	assert.equal(validateWriteSize("a".repeat(max)), null);
	const err = validateWriteSize("x".repeat(max + 1));
	assert.ok(err?.includes(`exceeds ${max}`) && err.includes(`got ${max + 1}`));
});

it("check_replace_gate", () => {
	assert.equal(checkReplaceGate(null, false), null);
	assert.equal(checkReplaceGate({ size: 0 }, false), null);
	assert.equal(checkReplaceGate({ size: 42 }, true), null);
	const err = checkReplaceGate({ size: 42 }, false);
	assert.ok(err?.includes("memory already holds 42 bytes"));
	assert.ok(err?.includes("force = true"));
	assert.ok(err?.includes("append"));
	assert.ok(err?.includes("edit"));
});

it("validate_write_tags", () => {
	const good = validateWriteTags(["auth_flow", "sessions"]);
	assert.equal(good.error, null);
	assert.deepEqual(good.normalized, ["auth_flow", "sessions"]);
	assert.equal(good.note, null);
	const coerced = validateWriteTags(["auth/login"]);
	assert.equal(coerced.error, null);
	assert.deepEqual(coerced.normalized, ["auth_login"]);
	assert.equal(coerced.note, "normalized: auth/login -> auth_login");
	const empty = validateWriteTags([]);
	assert.equal(empty.error, null);
	assert.deepEqual(empty.normalized, []);
	const rejected = validateWriteTags(["good", "!", "??"]);
	assert.ok(rejected.normalized.length === 0);
	const rerr = rejected.error!;
	assert.ok(rerr.includes("!, ??") && !rerr.includes("good"));
});

it("parse_frontmatter_extracts_tags_and_body", () => {
	const [fm, body] = parseFrontmatter("---\ntags:\n  - auth\n  - sessions\n---\n# Body\nText");
	assert.ok(fm instanceof Map);
	const tags = fm.get("tags") as string[];
	assert.equal(tags[0], "auth");
	assert.equal(tags[1], "sessions");
	assert.equal(body, "# Body\nText");
});

it("parse_frontmatter_falls_back_to_whole_content", () => {
	const inputs = [
		"Just content",
		"---\ntags:\n  - a\nbody without close",
		"---\n---\nbody",
		"---\n\n---\nbody",
		"---\nhello world\n---\nbody",
		"---\n- a\n- b\n---\nbody",
	];
	for (const input of inputs) {
		const [fm, body] = parseFrontmatter(input);
		assert.equal(body, input, `keeps content: ${JSON.stringify(input.slice(0, 24))}`);
		assert.equal(fm, null);
	}
});

it("parse_frontmatter_malformed_yaml_keeps_body", () => {
	const input = "---\ntags: [unterminated\n---\nbody";
	const [fm, body] = parseFrontmatter(input);
	assert.equal(body, input);
	assert.equal(fm, null);
});

it("parse_frontmatter_empty_tags_and_mid_body_rule", () => {
	const [fm, body] = parseFrontmatter("---\ntags:\n  - a\n---\npara1\n---\npara2");
	assert.equal(body, "para1\n---\npara2");
	assert.ok(fm instanceof Map);
	assert.deepEqual(fm.get("tags"), ["a"]);
	const [fm2, body2] = parseFrontmatter("---\ntags: []\n---\nbody text");
	assert.equal(body2, "body text");
	assert.ok(fm2 instanceof Map);
	assert.deepEqual(fm2.get("tags"), []);
});

it("extract_tags", () => {
	const tags = takeFrontmatter("---\ntags: [Auth Flow, auth_flow, Sessions]\n---\nbody");
	assert.deepEqual(tags.tags, ["auth_flow", "sessions"]);
	const single = takeFrontmatter("---\ntags: single_tag\n---\nbody");
	assert.deepEqual(single.tags, ["single_tag"]);
	assert.equal(takeFrontmatter("---\ntags: {}\n---\nbody").tags, null);
	assert.equal(takeFrontmatter("---\ntags: 42\n---\nbody").tags, null);
});

it("tags_for_file_uses_frontmatter", () => {
	const [tags] = tagsForFile("arch.md", "---\ntags:\n  - architecture\n  - rust\n---\nMicroservices");
	assert.deepEqual(tags, ["architecture", "rust"]);
});

it("tags_for_file_finds_tags_behind_a_dead_header", () => {
	const [tags] = tagsForFile("a.md", "---\ntags: {}\n---\n---\ntags: [git]\n---\nbody");
	assert.deepEqual(tags, ["git"]);
});

it("tags_for_file_does_not_index_a_leading_divider", () => {
	const [tags] = tagsForFile("n.md", "---\n# Section\n---\nbody");
	assert.deepEqual(tags, ["n"]);
});

it("read_keeps_a_divider_followed_by_a_bullet_list", () => {
	const note = "---\n- one\n- two\n---\nrest";
	assert.deepEqual(tagsForFile("n.md", note)[0], ["n"]);
	assert.ok(formatReadEntry("n.md", 30, note).includes("- one\n- two"));
});

it("tags_for_file_stem_fallbacks", () => {
	const vectors: Array<[string, string, string]> = [
		["architecture.md", "no frontmatter", "architecture"],
		["config.local.md", "no tags", "config_local"],
		[".bashrc", "no tags", "bashrc"],
		["...md", "no tags", "untagged"],
		["notes.md", "---\ntags: []\n---\nbody", "notes"],
		["deep/nested/Notes.md", "x", "notes"],
	];
	for (const [name, content, expected] of vectors) {
		const [tags] = tagsForFile(name, content);
		assert.equal(tags.length, 1, name);
		assert.equal(tags[0], expected, name);
	}
});

it("tags_for_file_propagates_read_errors", () => {
	const [tags, err] = tagsForFile("Notes.md", null);
	assert.equal(tags[0], "notes");
	assert.equal(err, "read error");
	const [, err2] = tagsForFile("Notes.md", null, "disk error");
	assert.equal(err2, "disk error");
});

it("format_tag_line_sorted_by_freq", () => {
	tmpCase((dir) => {
		const store = new MemoryStore();
		assert.equal(store.formatTagLine(dir, 50), null);
		writeMem(dir, "a.md", ["rare"], "A");
		writeMem(dir, "b.md", ["common"], "B");
		writeMem(dir, "c.md", ["common"], "C");
		writeMem(dir, "d.md", ["common"], "D");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "untagged.md"), "no tags");
		const line = store.formatTagLine(dir, 50)!;
		const commonPos = line.indexOf("common");
		const rarePos = line.indexOf("rare");
		assert.ok(commonPos >= 0 && rarePos >= 0 && commonPos < rarePos);
		assert.ok(line.includes("untagged"));
	})();
});

it("format_tag_line_truncates_above_cap", () => {
	tmpCase((dir) => {
		for (let i = 1; i <= 5; i++) writeMem(dir, `f${i}.md`, [`tag${i}`], String(i));
		const line = formatTagLineFromGroups(new MemoryStore().groupedTags(dir)[0], [], 3)!;
		assert.ok(line.startsWith("tag1, tag2, tag3 "));
		assert.ok(line.includes("2 tags omitted") && line.includes("use `list` to see all"));
	})();
});

class StubFs extends NodeFs {
	fail: string | null = null;
	overrideContent: string | null = null;
	override read(path: string): { ok: true; content: string } | { ok: false; error: string } {
		if (this.fail !== null) return { ok: false, error: this.fail };
		if (this.overrideContent !== null) return { ok: true, content: this.overrideContent };
		return super.read(path);
	}
}

it("grouped_tags_serves_unchanged_files_from_cache", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "body");
		const fs = new StubFs();
		const store = new MemoryStore(fs);
		assert.equal(store.groupedTags(dir)[0][0].tag, "auth");
		fs.fail = "cache miss: unchanged file was re-read";
		const [groups] = store.groupedTags(dir);
		assert.equal(groups[0].tag, "auth");
		assert.equal(groups[0].files.length, 1);
	})();
});

it("grouped_tags_cache_invalidated_when_file_changes", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "body");
		const store = new MemoryStore();
		assert.equal(store.groupedTags(dir)[0][0].tag, "auth");
		writeMem(dir, "a.md", ["storage"], "a longer body so size differs too");
		const [groups] = store.groupedTags(dir);
		assert.equal(groups[0].tag, "storage");
		assert.equal(groups.length, 1);
	})();
});

it("grouped_tags_never_caches_unreadable_files", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "body");
		const fs = new StubFs();
		const store = new MemoryStore(fs);
		fs.fail = "boom";
		const [groups1, warnings1] = store.groupedTags(dir);
		assert.equal(groups1.length, 0);
		assert.equal(warnings1.length, 1);
		assert.ok(warnings1[0]!.includes("boom"));
		fs.fail = null;
		const [groups2, warnings2] = store.groupedTags(dir);
		assert.equal(groups2[0]!.tag, "auth");
		assert.equal(warnings2.length, 0);
	})();
});

it("format_list_and_tag_line_warn_when_all_files_unreadable", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "body");
		const fs = new StubFs();
		fs.fail = "boom";
		const store = new MemoryStore(fs);
		const out = store.formatList(dir)[0]!;
		assert.ok(out.includes("unreadable memory files: a.md: boom"));
		assert.ok(out.includes(NO_MEMORIES_MSG));
		assert.equal(store.formatTagLine(dir, 50), "(unreadable: 1)");
	})();
});

it("format_read_matches_on_cached_tags_and_reads_fresh_content", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "old");
		const fs = new StubFs();
		const store = new MemoryStore(fs);
		assert.equal(store.groupedTags(dir)[0][0].tag, "auth");
		fs.overrideContent = "fresh body without frontmatter";
		const out = store.formatRead(dir, ["auth"])[0]!;
		assert.ok(out.includes("fresh body without frontmatter"));
	})();
});

it("format_read_warns_when_matched_file_unreadable_at_read_time", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "body");
		const fs = new StubFs();
		const store = new MemoryStore(fs);
		assert.equal(store.groupedTags(dir)[0][0].tag, "auth");
		fs.fail = "boom";
		const out = store.formatRead(dir, ["auth"])[0]!;
		assert.ok(out.includes("unreadable memory files: a.md: boom"));
		assert.ok(out.includes("no memory files matched any of the given tags"));
	})();
});

it("cap_read_output_caps_and_picks_hint", () => {
	const max = MAX_FILE_BYTES;
	const small = "a".repeat(100);
	assert.equal(capReadOutput(small, CAP_HINT_REWRITE), small);
	const big = "x".repeat(max + 50);
	assert.equal(capReadOutput(big, CAP_HINT_REWRITE, FULL_CTX), big);
	const out = capReadOutput(big, CAP_HINT_REWRITE);
	assert.ok(out.includes(`truncated at ${max} bytes`));
	assert.equal(out.slice(0, max), "x".repeat(max));
	assert.ok(out.includes(CAP_HINT_REWRITE));
	const narrow = capReadOutput(big, CAP_HINT_NARROW);
	assert.ok(narrow.includes(CAP_HINT_NARROW) && !narrow.includes(CAP_HINT_REWRITE));
});

it("cap_read_output_never_splits_utf8_codepoint", () => {
	const max = MAX_FILE_BYTES;
	const big = `x${"\u00e9".repeat(max)}`;
	const out = capReadOutput(big, CAP_HINT_REWRITE);
	const prefix = out.match(/^(.*?)\n\.\.\. \(output truncated/s)?.[1];
	assert.ok(prefix !== undefined);
	assert.equal(Buffer.byteLength(prefix!), max - 1);
	assert.equal(Buffer.from(prefix!).at(-1), 0xa9);
});

it("encode_frontmatter_round_trips", () => {
	const fm = encodeFrontmatter(["auth", "sessions"]);
	assert.match(fm, /^---\n/);
	assert.match(fm, /\n---\n$/);
	const [parsedFm] = parseFrontmatter(`${fm}body`);
	assert.deepEqual((parsedFm as Map<string, unknown>).get("tags"), ["auth", "sessions"]);
	assert.equal(takeFrontmatter(`${encodeFrontmatter([])}body`).tags, null);
});

it("encode_frontmatter_is_absent_without_tags", () => {
	assert.equal(encodeFrontmatter([]), "");
});

it("encode_frontmatter_matches_maki_quoting", () => {
	assert.equal(encodeFrontmatter(["auth", "sessions"]), "---\ntags:\n- auth\n- sessions\n---\n");
	assert.equal(encodeFrontmatter(["true", "123", "auth"]), '---\ntags:\n- "true"\n- "123"\n- auth\n---\n');
});

it("take_frontmatter_recovers_included_tags", () => {
	const { tags, body, stripped } = takeFrontmatter("---\ntags: [gotchas, rust]\n---\n\n# Guard\n\nbody");
	assert.equal(stripped, true);
	assert.deepEqual(tags, ["gotchas", "rust"]);
	assert.equal(body, "# Guard\n\nbody");
});

it("take_frontmatter_heals_a_doubled_block", () => {
	const { tags, body } = takeFrontmatter("---\ntags: {}\n---\n---\ntags: [Git]\n---\nbody");
	assert.deepEqual(tags, ["git"]);
	assert.equal(body, "body");
});

it("take_frontmatter_strips_tags_without_adopting_other_keys", () => {
	const { tags, body, stripped } = takeFrontmatter("---\ntitle: x\n---\nbody");
	assert.equal(stripped, true);
	assert.equal(tags, null);
	assert.equal(body, "body");
});

it("take_frontmatter_leaves_plain_bodies_alone", () => {
	const vectors: Array<[string, string]> = [
		["plain body", "plain body"],
		["---\nhello world\n---\nx", "---\nhello world\n---\nx"],
		["---\n\n---\nbody", "---\n\n---\nbody"],
		["---\n- one\n- two\n---\nrest", "---\n- one\n- two\n---\nrest"],
		["body\n---\ntags: [late]\n---", "body\n---\ntags: [late]\n---"],
	];
	for (const [input, expected] of vectors) {
		const { tags, body, stripped } = takeFrontmatter(input);
		assert.equal(stripped, false, input);
		assert.equal(tags, null, input);
		assert.equal(body, expected, input);
	}
});

it("format_read_entry_peels_a_dead_header_and_keeps_a_divider", () => {
	const doubled = formatReadEntry("a.md", 60, "---\ntags: {}\n---\n---\ntags: [git]\n---\nbody");
	assert.match(doubled, /^a\.md \(60 bytes\) \[git\]/);
	assert.equal(doubled.match(/\n\n([\s\S]*)$/)?.[1], "body");
	const divider = formatReadEntry("n.md", 30, "---\n# Section\n---\nbody");
	assert.ok(divider.includes("---\n# Section"));
});

it("format_read_union_headers_and_no_match", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "A body");
		writeMem(dir, "b.md", ["sessions"], "B body");
		writeMem(dir, "c.md", ["auth", "sessions"], "C body");
		const store = new MemoryStore();
		const [result, err] = store.formatRead(dir, ["auth"]);
		assert.equal(err, null);
		assert.match(result!, /a\.md \(\d+ bytes\) \[auth\]/);
		assert.match(result!, /c\.md \(\d+ bytes\) \[auth, sessions\]/);
		assert.ok(!result!.includes("b.md"));
		assert.ok(result!.includes("A body") && !result!.includes("tags:"));
		const [union] = store.formatRead(dir, ["auth", "sessions"]);
		assert.ok(union!.includes("a.md") && union!.includes("b.md") && union!.includes("c.md"));
		assert.equal(
			store.formatRead(dir, ["nope"])[0],
			"no memory files matched any of the given tags; use `list` to see available tags",
		);
	})();
});

it("format_read_normalizes_request_and_stem", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth_flow"], "A");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "notes.md"), "no frontmatter");
		const store = new MemoryStore();
		assert.ok(store.formatRead(dir, ["Auth-Flow", "AUTH FLOW"])[0]!.includes("a.md"));
		const result = store.formatRead(dir, ["notes"])[0]!;
		assert.ok(result.includes("notes.md") && result.includes("no frontmatter"));
	})();
});

it("format_read_invalid_tags", () => {
	tmpCase((dir) => {
		writeMem(dir, "a.md", ["auth"], "A");
		const store = new MemoryStore();
		const [result, err] = store.formatRead(dir, ["!!!", ""]);
		assert.equal(result, null);
		assert.ok(err!.includes("no valid tags") && err!.includes("!!!"));
		const [partial, perr] = store.formatRead(dir, ["auth", "!!!"]);
		assert.equal(perr, null);
		const wpos = partial!.indexOf("warning: ignored invalid tag");
		assert.ok(wpos >= 0 && wpos < partial!.indexOf("a.md"));
	})();
});

it("format_read_oversized_picks_hint_by_match_count", () => {
	tmpCase((dir) => {
		const max = MAX_FILE_BYTES;
		const one = join(dir, "one");
		const many = join(dir, "many");
		mkdirSync(one, { recursive: true });
		mkdirSync(many, { recursive: true });
		writeMem(one, "big.md", ["bulk"], "x".repeat(max + 50));
		const half = Math.floor(max / 2) + 100;
		writeMem(many, "a.md", ["bulk"], "a".repeat(half));
		writeMem(many, "b.md", ["bulk"], "b".repeat(half));
		const store = new MemoryStore();
		const single = store.formatRead(one, ["bulk"])[0]!;
		assert.ok(single.includes("truncated at"));
		assert.ok(single.includes(CAP_HINT_REWRITE) && !single.includes(CAP_HINT_NARROW));
		const concat = store.formatRead(many, ["bulk"])[0]!;
		assert.ok(concat.includes("truncated at"));
		assert.ok(concat.includes(CAP_HINT_NARROW) && !concat.includes(CAP_HINT_REWRITE));
		const completeSingle = store.formatRead(one, ["bulk"], FULL_CTX)[0]!;
		assert.ok(completeSingle.includes("x".repeat(max + 50)));
		const completeMany = store.formatRead(many, ["bulk"], FULL_CTX)[0]!;
		assert.ok(completeMany.includes("a".repeat(half)));
		assert.ok(completeMany.includes("b".repeat(half)));
		assert.ok(!completeMany.includes("truncated at"));
	})();
});

it("format_read_entry", () => {
	const formatted = formatReadEntry("arch.md", 42, "---\ntags:\n  - auth\n  - sessions\n---\n# Body\ntext");
	assert.match(formatted, /^arch\.md \(42 bytes\) \[auth, sessions\]/);
	assert.ok(formatted.includes("\n# Body\ntext") && !formatted.includes("---"));
	assert.equal(formatReadEntry("notes.md", 12, "just a body"), "notes.md (12 bytes)\n\njust a body");
});

it("validate_input", () => {
	const okInputs: Array<Record<string, unknown>> = [
		{ command: "list" },
		{ command: "read", tags: ["auth"] },
		{ command: "read", path: "a.md" },
		{ command: "write", path: "a.md", content: "x" },
		{ command: "write", path: "a.md", content: "x", tags: [] },
		{ command: "append", path: "a.md", content: "x" },
		{ command: "delete", path: "a.md" },
	];
	for (const [i, input] of okInputs.entries()) {
		assert.equal(validateInput(input), null, `ok input #${i + 1}`);
	}
	const bad: Array<[Record<string, unknown>, RegExp]> = [
		[{ command: "find" }, /unknown command/],
		[{ command: "read" }, /path.*or.*tags/],
		[{ command: "read", path: "a.md", tags: ["auth"] }, /not both/],
		[{ command: "read", tags: "auth" }, /must be an array/],
		[{ command: "write" }, /path/],
		[{ command: "write", path: "a.md" }, /content/],
		[{ command: "append" }, /path/],
		[{ command: "append", path: "a.md" }, /content/],
		[{ command: "delete" }, /path/],
	];
	for (const [input, pattern] of bad) {
		const err = validateInput(input);
		assert.ok(err && pattern.test(err), `expected ${pattern} for ${JSON.stringify(input)}, got ${String(err)}`);
	}
});

const ONE_TAG = encodeFrontmatter(["auth"]);

it("append_note_creates_a_note_then_adds_to_it", () => {
	tmpCase((dir) => {
		const store = new MemoryStore();
		let [res, err] = store.appendNote(dir, "log.md", "## first\n", ["auth"]);
		assert.equal(err, null);
		assert.match(res!.llm_output, /^appended log\.md \(created, \d+ bytes; tags: auth\)/);
		[res, err] = store.appendNote(dir, "log.md", "## second\n", undefined);
		assert.equal(err, null);
		assert.match(res!.llm_output, /^appended log\.md \(now \d+ bytes; tags: auth\)/);
		assert.equal(contentOf(new NodeFs().read(join(dir, "log.md"))), `${ONE_TAG}## first\n## second\n`);
	})();
});

it("append_note_keeps_the_header_of_an_existing_note", () => {
	tmpCase((dir) => {
		writeMem(dir, "log.md", ["auth"], "one\n");
		const store = new MemoryStore();
		const [res] = store.appendNote(dir, "log.md", "two\n", ["sessions"]);
		assert.ok(res!.llm_output.includes("kept the tags"));
		assert.equal(contentOf(new NodeFs().read(join(dir, "log.md"))), `${ONE_TAG}one\ntwo\n`);
	})();
});

it("append_note_peels_a_frontmatter_block_off_content", () => {
	tmpCase((dir) => {
		writeMem(dir, "log.md", ["auth"], "one\n");
		const store = new MemoryStore();
		const [res] = store.appendNote(dir, "log.md", "---\ntags:\n  - net\n---\ntwo\n", undefined);
		assert.ok(res!.llm_output.includes("kept the tags"));
		assert.equal(contentOf(new NodeFs().read(join(dir, "log.md"))), `${ONE_TAG}one\ntwo\n`);
	})();
});

it("append_note_lands_the_delta_on_a_line_of_its_own", () => {
	tmpCase((dir) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "log.md"), `${ONE_TAG}one`);
		const store = new MemoryStore();
		store.appendNote(dir, "log.md", "two", undefined);
		assert.equal(contentOf(new NodeFs().read(join(dir, "log.md"))), `${ONE_TAG}one\ntwo\n`);
	})();
});

it("append_note_refuses_deltas_that_would_outgrow_the_read_cap", () => {
	tmpCase((dir) => {
		const seed = "x".repeat(MAX_FILE_BYTES - 2);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "big.md"), seed);
		const store = new MemoryStore();
		const [res, err] = store.appendNote(dir, "big.md", "more\n", undefined);
		assert.equal(res, null);
		assert.ok(err!.includes(`over the ${MAX_FILE_BYTES} byte cap`));
		assert.ok(err!.includes("condense it with `write`"));
		assert.ok(err!.includes("force = true"));
		assert.equal(contentOf(new NodeFs().read(join(dir, "big.md"))), seed);
	})();
});

it("append_note_refuses_any_delta_on_a_note_already_over_the_cap", () => {
	tmpCase((dir) => {
		const seed = "x".repeat(MAX_FILE_BYTES + 100);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "fat.md"), seed);
		const store = new MemoryStore();
		const [res, err] = store.appendNote(dir, "fat.md", "one", undefined);
		assert.equal(res, null);
		assert.ok(err!.includes("byte cap"));
		assert.equal(contentOf(new NodeFs().read(join(dir, "fat.md"))), seed);
	})();
});

it("unknown_command_points_at_the_edit_tool", () => {
	const cases: Array<[Record<string, unknown>, RegExp]> = [
		[{ command: "edit", path: "notes.md" }, /notes\.md$/],
		[{ command: "str_replace" }, /<name>$/],
	];
	for (const [input, pattern] of cases) {
		const err = validateInput(input, "/home/u/mem");
		assert.ok(err?.includes("unknown command"));
		assert.ok(err!.includes("`edit` on /home/u/mem"));
		assert.match(err!, pattern);
	}
	const err = validateInput({ command: "edit" });
	assert.ok(err && !err.includes("`edit`"));
});

it("files_with_tags_lists_every_file_once", () => {
	tmpCase((dir) => {
		const store = new MemoryStore();
		assert.equal(store.filesWithTags(dir)[0].length, 0);
		writeMem(dir, "b.md", ["gotchas", "architecture"], "body");
		writeMem(dir, "a.md", ["architecture"], "longer body here");
		const [files] = store.filesWithTags(dir);
		assert.equal(files.length, 2);
		assert.equal(files[0]!.name, "a.md");
		assert.equal(files[1]!.name, "b.md");
		assert.equal(files[0]!.size, Buffer.byteLength(`${encodeFrontmatter(["architecture"])}longer body here`));
		assert.equal(files[1]!.tags.join(","), "gotchas,architecture");
	})();
});

it("group_by_tag_sorts_by_count_then_name", () => {
	const files = [
		{ name: "a.md", size: 1, tags: ["zeta", "shared"] },
		{ name: "b.md", size: 2, tags: ["alpha", "shared"] },
	];
	const groups = groupByTag(files);
	assert.equal(groups.length, 3);
	assert.equal(groups[0]!.tag, "shared");
	assert.equal(groups[0]!.files.length, 2);
	assert.equal(groups[0]!.files[0]!.size, 1);
	assert.equal(groups[1]!.tag, "alpha");
	assert.equal(groups[2]!.tag, "zeta");
});

it("format_size_switches_unit_at_one_kib", () => {
	assert.equal(formatSize(1023), "1023B");
	assert.equal(formatSize(1024), "1.0K");
	assert.equal(formatSize(1536), "1.5K");
});

it("detail_parts_end_with_the_size_and_truncate_the_tags", () => {
	const parts = detailParts(1234, ["gotchas", "architecture"]);
	assert.equal(parts[0][0], "gotchas, architecture");
	assert.equal(parts[0][1], "keybind_section");
	assert.equal(parts[0].elastic, true);
	assert.equal(parts[1][0], " · 1.2K");
	assert.equal(parts[1][1], "dim");
	assert.equal(parts[1].elastic, undefined);
	const bare = detailParts(12, []);
	assert.equal(bare[0][0], "12B");
	assert.equal(bare[1], undefined);
});

// --- added behaviour --------------------------------------------------------

it("git root finds nearest ancestor with .git directory or file (worktree)", () => {
	const top = tmp();
	const repo = join(top, "repo");
	const nested = join(repo, "a", "b");
	const worktree = join(top, "worktree");
	const wtNested = join(worktree, "src");
	mkdirSync(join(repo, ".git"), { recursive: true });
	mkdirSync(nested, { recursive: true });
	mkdirSync(join(worktree, ".git"), { recursive: true });
	mkdirSync(join(worktree, ".git"), { recursive: true });
	// A worktree's .git is a file pointing elsewhere; delete the directory and write the file.
	rmSync(join(worktree, ".git"), { recursive: true, force: true });
	writeFileSync(join(worktree, ".git"), "gitdir: /somewhere/else\n");
	mkdirSync(wtNested, { recursive: true });
	const fs = new NodeFs();
	assert.equal(findGitRoot(nested, fs), repo);
	assert.equal(findGitRoot(wtNested, fs), worktree);
	const plain = join(top, "plain", "sub");
	mkdirSync(plain, { recursive: true });
	assert.equal(findGitRoot(plain, fs), plain);
	const state = join(top, "state");
	const memoryDir = projectMemoryDir(wtNested, state, fs);
	assert.equal(memoryDir, join(state, "projects", `${projectId(worktree)}`, "memories"));
});

it("safe_resolve_refuses_symlinks_that_leave_the_memories_folder", () => {
	const top = tmp();
	const memories = join(top, "memories");
	const outside = join(top, "outside.md");
	mkdirSync(memories, { recursive: true });
	writeFileSync(outside, "private");
	symlinkSync(outside, join(memories, "leak.md"));
	const [leak, leakErr] = safeResolve(memories, "leak.md");
	assert.equal(leak, null);
	assert.match(leakErr!, /traversal/);
	// A dangling symlink to a path outside is refused too (writing would follow it).
	const danglingTarget = join(top, "not-there.md");
	symlinkSync(danglingTarget, join(memories, "dangling.md"));
	const [dangling, danglingErr] = safeResolve(memories, "dangling.md");
	assert.equal(dangling, null);
	assert.match(danglingErr!, /traversal/);
	// A directory symlink out of the folder is refused as well.
	const outsideDir = join(top, "outside-dir");
	mkdirSync(outsideDir, { recursive: true });
	symlinkSync(outsideDir, join(memories, "dir"));
	const [throughDir, dirErr] = safeResolve(memories, "dir/escape.md");
	assert.equal(throughDir, null);
	assert.match(dirErr!, /traversal/);
	// A symlink that stays inside the folder is allowed and resolved.
	const inside = join(memories, "inside.md");
	writeFileSync(inside, "inside");
	symlinkSync(inside, join(memories, "alias.md"));
	const [alias, aliasErr] = safeResolve(memories, "alias.md");
	assert.equal(aliasErr, null);
	assert.match(alias!, /inside\.md$/);
});

it("machine scope: another machine says not available there", () => {
	const fs = new NodeFs();
	const state = tmp();
	const location = { machine: "device-a", folder: state };
	assert.deepEqual(resolveMemoryForLocation(location, "device-a", state, fs), {
		dir: projectMemoryDir(state, state, fs),
		err: null,
	});
	assert.deepEqual(resolveMemoryForLocation(location, "device-b", state, fs), {
		dir: null,
		err: NOT_ON_THIS_DEVICE,
	});
	assert.deepEqual(resolveMemoryForLocation(undefined, "device-a", state, fs), {
		dir: null,
		err: "cannot resolve project dir",
	});
	assert.deepEqual(resolveMemoryForLocation(location, "device-a", null, fs), {
		dir: null,
		err: "cannot resolve state dir",
	});
});

it("write/read/delete tool behaviour and project isolation", () => {
	const top = tmp();
	const state = join(top, "state");
	const projectA = join(top, "proj-a");
	const projectB = join(top, "proj-b");
	mkdirSync(projectA, { recursive: true });
	mkdirSync(projectB, { recursive: true });
	mkdirSync(join(projectA, ".git"), { recursive: true });
	mkdirSync(join(projectB, ".git"), { recursive: true });
	const fs = new NodeFs();
	const store = new MemoryStore(fs);
	const dirA = projectMemoryDir(projectA, state, fs);
	const dirB = projectMemoryDir(projectB, state, fs);
	assert.notEqual(dirA, dirB);
	// write creates with tags, a replacing write is gated unless forced
	let res = executeMemory(
		{ command: "write", path: "arch.md", content: "first body", tags: ["Auth Flow"] },
		dirA,
		null,
		store,
	);
	assert.equal(res.is_error, undefined);
	assert.match(res.llm_output, /^wrote arch\.md \(tags: auth_flow\)\. normalized: Auth Flow -> auth_flow$/);
	res = executeMemory({ command: "write", path: "arch.md", content: "second" }, dirA, null, store);
	assert.equal(res.is_error, true);
	assert.match(res.llm_output, /^error: memory already holds \d+ bytes: use append/);
	res = executeMemory({ command: "write", path: "arch.md", content: "second", force: true }, dirA, null, store);
	assert.equal(res.is_error, undefined);
	assert.match(
		res.llm_output,
		/^replaced arch\.md \(\d+ -> \d+ bytes, tags: none, indexed under the filename stem\)$/,
	);
	// list/read carry the dir prefix
	res = executeMemory({ command: "list" }, dirA, null, store);
	assert.ok(res.llm_output.startsWith(`dir: ${dirA}\n\n`));
	assert.ok(res.llm_output.includes("arch (1)"));
	assert.ok(!res.llm_output.includes("first body"));
	// frontmatter in content is peeled, adopted when no explicit tags and reported
	res = executeMemory(
		{ command: "write", path: "note.md", content: "---\ntags: [Rust Lang]\n---\nbody" },
		dirA,
		null,
		store,
	);
	assert.equal(res.is_error, undefined);
	assert.ok(res.llm_output.includes("used the tags from the frontmatter in `content`"));
	assert.ok(contentOf(fs.read(join(dirA, "note.md"))).includes("- rust_lang"));
	// read by path and tags
	res = executeMemory({ command: "read", path: "note.md" }, dirA, null, store);
	assert.ok(res.llm_output.includes("note.md (") && res.llm_output.includes("[rust_lang]"));
	assert.ok(res.llm_output.includes("\nbody"));
	res = executeMemory({ command: "read", tags: ["rust_lang"] }, dirA, null, store);
	assert.ok(res.llm_output.includes("note.md"));
	// append creates and appends; delete removes; missing path error
	res = executeMemory({ command: "append", path: "log.md", content: "one", tags: ["log"] }, dirA, null, store);
	assert.equal(res.is_error, undefined);
	res = executeMemory({ command: "append", path: "log.md", content: "two" }, dirA, null, store);
	assert.equal(res.is_error, undefined);
	assert.ok(contentOf(fs.read(join(dirA, "log.md"))).endsWith("one\ntwo\n"));
	res = executeMemory({ command: "delete", path: "log.md" }, dirA, null, store);
	assert.equal(res.llm_output, "deleted log.md");
	res = executeMemory({ command: "delete", path: "log.md" }, dirA, null, store);
	assert.equal(res.is_error, true);
	assert.match(res.llm_output, /^error: 'log\.md' does not exist$/);
	// bad inputs and traversal
	res = executeMemory({ command: "read", path: "../outside" }, dirA, null, store);
	assert.equal(res.is_error, true);
	assert.ok(res.llm_output.includes("path traversal"));
	res = executeMemory({ command: "nope" }, dirA, null, store);
	assert.ok(res.llm_output.includes("unknown command 'nope'"));
	assert.ok(res.llm_output.includes(`use \`edit\` on ${dirA}/<name>`));
	// B has no access to A's notes, and each folder holds only its own.
	assert.equal(executeMemory({ command: "list" }, dirB, null, store).llm_output, `dir: ${dirB}\n\nNo memories yet.`);
	assert.equal(executeMemory({ command: "read", path: "note.md" }, dirB, null, store).is_error, true);
	assert.ok(!fs.read(join(dirB, "note.md")).ok);
});

void [caseRun, failures];
