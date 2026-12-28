// The Python bridge script, run by Hermes's own Python (`mnemosyne-wrapper.json`) with `python -u -c <script>`. It is
// kept in a TypeScript string so the server facet's bundle carries it: a bundled facet cannot read a file beside its
// source. Read-only: it opens each profile's database with `mode=ro` and `PRAGMA query_only=ON`, never initializes a
// database (no `init_db`, no `BeamMemory.__init__`), never migrates, never writes. It prints one JSON `ready` line,
// then answers each JSON request line.

export const BRIDGE_PYTHON = String.raw`import json
import os
import re
import sqlite3
import sys
from pathlib import Path
from urllib.parse import quote

# Read-only Mnemosyne bridge for Pi Roam. One process answers for every profile of one Hermes home.
#
# Hermes notices nothing: every database is opened read-only (mode=ro, PRAGMA query_only=ON), recall is asked not to
# count recalls (_track_recall=False) and not to write a provenance line (_skip_provenance=True). Embeddings are off in
# this process (the server sets MNEMOSYNE_EMBEDDINGS_OFF=1), so no model is loaded, downloaded or cached and recall is
# lexical (FTS5) only. The Mnemosyne classes are used without their constructors, which run DDL and migrations; this
# file was written and tested against mnemosyne-memory 4.2.5 and reports its version on the ready line.

PROFILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
RECALL_LIMIT_MAX = 20
PINNED_ROWS_MAX = 200

IMPORT_ERROR = None
VERSION = None
_beam = None

try:
    import mnemosyne as _mnemosyne
    VERSION = getattr(_mnemosyne, "__version__", "unknown")
    import mnemosyne.core.beam as _beam
except Exception as exc:  # reported on the ready line; every request then fails with the same words
    IMPORT_ERROR = "%s: %s" % (type(exc).__name__, exc)


class BadRequest(Exception):
    def __init__(self, kind, message):
        Exception.__init__(self, message)
        self.kind = kind
        self.message = message


def _hermes_home():
    home = os.environ.get("HERMES_HOME")
    return Path(home).expanduser() if home else Path.home() / ".hermes"


def db_path(profile):
    if not isinstance(profile, str) or not PROFILE_NAME.match(profile):
        raise BadRequest("bad-request", "not a profile name: %r" % (profile,))
    home = _hermes_home()
    if profile == "default":
        return home / "mnemosyne" / "data" / "mnemosyne.db"
    return home / "profiles" / profile / "mnemosyne" / "data" / "mnemosyne.db"


def _load_vec(conn):
    try:
        import sqlite_vec
        conn.enable_load_extension(True)
        sqlite_vec.load(conn)
        conn.enable_load_extension(False)
    except Exception:
        pass  # vector tables need the extension; FTS5 recall works without it


_OPEN = {}


def _beam_for(profile):
    """A read-only BeamMemory for profile, cached while its database file stays the same."""
    path = db_path(profile)
    if not path.is_file():
        raise BadRequest("missing-profile", "profile %r has no Mnemosyne database on this machine" % (profile,))
    if _beam is None:
        raise BadRequest("bridge-error", "Mnemosyne could not be loaded: %s" % (IMPORT_ERROR,))
    try:
        st = path.stat()
        key = (st.st_dev, st.st_ino)
        cached = _OPEN.get(profile)
        if cached is not None and cached["key"] == key:
            return cached["beam"]
        if cached is not None:
            try:
                cached["conn"].close()
            except Exception:
                pass
        factory = getattr(_beam, "_BeamConnection", sqlite3.Connection)
        conn = sqlite3.connect(
            "file:%s?mode=ro" % quote(str(path)),
            uri=True,
            check_same_thread=False,
            factory=factory,
            timeout=0.5,
        )
        conn.row_factory = sqlite3.Row
        _load_vec(conn)
        conn.execute("PRAGMA query_only = ON")
        conn.execute("PRAGMA busy_timeout = 500")
        beam = object.__new__(_beam.BeamMemory)
        # What BeamMemory.__init__ would set, without its init_beam() DDL and migrations.
        beam.session_id = "pi-roam"
        beam.author_id = None
        beam.author_type = None
        beam.channel_id = None
        beam.db_path = path
        beam.use_cloud = False
        beam.episodic_graph = None
        beam.veracity_consolidator = None
        beam.canonical = None
        beam.annotations = None
        beam.media = None
        beam._event_emitter = None
        beam._extraction_client = None
        beam._extraction_buffer = []
        beam.conn = conn
        _OPEN[profile] = {"key": key, "conn": conn, "beam": beam}
        return beam
    except BadRequest:
        raise
    except Exception as exc:
        raise BadRequest("bridge-error", "%s: %s" % (type(exc).__name__, exc))


def _item(row, project):
    return {
        "id": str(row.get("id") or ""),
        "content": str(row.get("content") or ""),
        "source": str(row.get("source") or ""),
        "timestamp": str(row.get("timestamp") or ""),
        "importance": float(row.get("importance") or 0.0),
        "scope": str(row.get("scope") or ""),
        "channelId": str(row.get("channel_id") or ""),
        "authorId": str(row.get("author_id") or ""),
        "veracity": str(row.get("veracity") or ""),
        "tier": str(row.get("tier") or ""),
        "raw": str(row.get("source") or "") == "conversation",
        "project": bool(project),
    }


def _recall(beam, query, top_k, channel):
    kwargs = {
        "top_k": top_k,
        "_cross_session": True,
        "_track_recall": False,
        "_skip_provenance": True,
    }
    if channel:
        kwargs["channel_id"] = channel
    rows = beam.recall(query, **kwargs)
    if isinstance(rows, dict):
        rows = rows.get("results", [])
    return [dict(row) for row in rows]


RECALL_FETCH_MIN = 30
RECALL_FETCH_MAX = 5000
MEMORY_TIERS = ("working", "episodic")


def _memory_row(row):
    """The recall row as a memory row readable by id, or None for a synthetic one.

    Mnemosyne's recall can also return MEMORIA summaries and aggregated facts whose ids are not rows of
    working_memory or episodic_memory ("memoria_*", "cf_*"); read looks rows up by id, so those are left out. A
    "memoria_source_<id>" duplicate maps to the memory row it copies.
    """
    tier = str(row.get("tier") or "")
    if tier in MEMORY_TIERS:
        return row
    if tier == "memoria_source" and row.get("source_memory_id"):
        copied = dict(row)
        copied["id"] = str(row["source_memory_id"])
        copied["tier"] = "working"
        copied.pop("source_memory_id", None)
        return copied
    return None


def _recall_items(beam, query, limit, channel, include_raw):
    """Up to limit memory rows from recall, and the ids of raw rows left out.

    Without raw rows, a profile can be mostly conversation turns that outrank every fact, so one fetch can come
    back all raw or empty. Each round asks recall for more rows (four times as many) until enough non-raw rows are
    there, recall returned fewer rows than asked (no more matches) or the fetch cap is reached.
    """
    k = max(limit, 1) if include_raw else max(limit * 3, RECALL_FETCH_MIN)
    while True:
        rows = _recall(beam, query, k, channel)
        kept = []
        hidden = []
        seen = set()
        for row in rows:
            row = _memory_row(row)
            if row is None:
                continue
            rid = str(row.get("id") or "")
            if not rid or rid in seen:
                continue
            seen.add(rid)
            raw = str(row.get("source") or "") == "conversation"
            if raw and not include_raw:
                hidden.append(rid)
                continue
            kept.append(row)
        if include_raw or len(kept) >= limit or len(rows) < k or k >= RECALL_FETCH_MAX:
            return kept[:limit], hidden
        k = min(RECALL_FETCH_MAX, k * 4)


def op_recall(args):
    profile = args.get("profile")
    query = args.get("query")
    if not isinstance(query, str) or not query.strip():
        raise BadRequest("bad-request", "empty query")
    limit = args.get("limit", 8)
    try:
        limit = int(limit)
    except Exception:
        limit = 8
    limit = max(1, min(RECALL_LIMIT_MAX, limit))
    include_raw = bool(args.get("includeRaw"))
    project = args.get("project")
    project = project if isinstance(project, str) and project else None
    beam = _beam_for(profile)
    channel = ("project:" + project) if project else None
    rounds = []
    if channel:
        rounds.append((channel, True))
    rounds.append((None, False))
    out = []
    seen = set()
    hidden_ids = set()
    for at, from_project in rounds:
        rows, hidden = _recall_items(beam, query, limit, at, include_raw)
        hidden_ids.update(hidden)
        for row in rows:
            if len(out) >= limit:
                break
            rid = str(row.get("id") or "")
            if rid in seen:
                continue
            seen.add(rid)
            is_project = from_project or (channel is not None and str(row.get("channel_id") or "") == channel)
            out.append(_item(row, is_project))
    hidden_raw = 0 if include_raw else len(hidden_ids - seen)
    return {"results": out, "hiddenRaw": hidden_raw}


def op_read(args):
    profile = args.get("profile")
    rid = args.get("id")
    include_raw = bool(args.get("includeRaw"))
    if not isinstance(rid, str) or not rid:
        raise BadRequest("bad-request", "missing id")
    beam = _beam_for(profile)
    conn = beam.conn
    row = None
    pinned = False
    for table, sql in (
        (
            "working_memory",
            "SELECT id, content, source, timestamp, importance, scope, channel_id, author_id, veracity, pinned "
            "FROM working_memory WHERE id = ?",
        ),
        (
            "episodic_memory",
            "SELECT id, content, source, timestamp, importance, scope, channel_id, author_id, veracity "
            "FROM episodic_memory WHERE id = ?",
        ),
    ):
        got = conn.execute(sql, (rid,)).fetchone()
        if got is not None:
            row = dict(got)
            pinned = bool(row.pop("pinned", 0) or 0) if table == "working_memory" else False
            row["tier"] = table
            break
    if row is None:
        return {"found": False}
    item = _item(row, False)
    if item["raw"] and not include_raw:
        raise BadRequest("raw-hidden", "that is a raw conversation message; raw messages are off for this mapping")
    return {"found": True, "item": item, "pinned": pinned}


def op_pinned(args):
    profile = args.get("profile")
    project = args.get("project")
    include_raw = bool(args.get("includeRaw"))
    if not isinstance(project, str) or not project:
        return {"facts": []}
    beam = _beam_for(profile)
    sql = (
        "SELECT id, content, source, timestamp, importance, scope, channel_id, author_id, veracity "
        "FROM working_memory "
        "WHERE pinned = 1 AND channel_id = ? AND superseded_by IS NULL "
        "AND (valid_until IS NULL OR julianday(valid_until) > julianday('now')) "
    )
    params = ["project:" + project]
    if not include_raw:
        sql += "AND COALESCE(source, '') <> 'conversation' "
    sql += "ORDER BY id LIMIT %d" % PINNED_ROWS_MAX
    rows = [dict(row) for row in beam.conn.execute(sql, params).fetchall()]
    facts = []
    for row in rows:
        item = _item(row, True)
        item["tier"] = "working"
        facts.append(item)
    return {"facts": facts}


HANDLERS = {"recall": op_recall, "read": op_read, "pinned": op_pinned}


def _write(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stdin.reconfigure(encoding="utf-8")
    except Exception:
        pass
    if _beam is None:
        _write({"event": "ready", "error": IMPORT_ERROR})
    else:
        _write({"event": "ready", "version": VERSION})
    while True:
        try:
            line = sys.stdin.readline()
        except Exception:
            break
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            msg = json.loads(line)
            if not isinstance(msg, dict):
                raise BadRequest("bad-request", "request is not an object")
            rid = msg.get("req")
            handler = HANDLERS.get(msg.get("op"))
            if handler is None:
                raise BadRequest("bad-request", "unknown op: %r" % (msg.get("op"),))
            result = handler(msg)
            _write({"req": rid, "ok": True, "result": result})
        except BadRequest as exc:
            _write({"req": rid, "ok": False, "kind": exc.kind, "error": exc.message})
        except Exception as exc:
            _write({"req": rid, "ok": False, "kind": "bridge-error", "error": "%s: %s" % (type(exc).__name__, exc)})


if __name__ == "__main__":
    main()
`;
