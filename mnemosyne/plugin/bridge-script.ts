// The Python bridge script, run by Hermes's own Python (`mnemosyne-wrapper.json`) with `python -u -c <script>`. It is
// kept in a TypeScript string so the server facet's bundle carries it: a bundled facet cannot read a file beside its
// source. Reads open each profile's database read-only (`mode=ro`, `PRAGMA query_only=ON`) and never initialize a
// database (no `init_db`, no `BeamMemory.__init__`), migrate or write. Writes use one separate read-write connection
// per profile, only when the Mnemosyne version is the tested one (4.2.5), only on rows Pi Roam wrote, in short
// transactions with `BEGIN IMMEDIATE` that also run Mnemosyne's own working-memory trim. It prints one JSON `ready`
// line, then answers each JSON request line.

export const BRIDGE_PYTHON = String.raw`import json
import os
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

# Hermes memory bridge for Pi Roam. Each process answers for every profile of one Hermes home (a read process and a
# write process, so a read timeout never kills a write in flight).
#
# Hermes notices nothing: reads are read-only (mode=ro, PRAGMA query_only=ON) and recall is asked not to count recalls
# (_track_recall=False) or write a provenance line (_skip_provenance=True). Embeddings are off in this process (the
# server sets MNEMOSYNE_EMBEDDINGS_OFF=1), so no model is loaded, downloaded or cached and recall is lexical (FTS5)
# only. Writes are Pi Roam's own rows (author_id='pi-roam', session_id='pi-roam', scope='global', pinned=1 in the same
# insert), short BEGIN IMMEDIATE transactions on a separate connection, with no schema changes and no sleep, repair,
# import or export. The Mnemosyne classes are used without their constructors, which run DDL and migrations; this file
# was written and tested against mnemosyne-memory 4.2.5 and reports its version on the ready line. Writing is refused
# on any other version; reading continues.

PROFILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
RECALL_LIMIT_MAX = 20
PINNED_ROWS_MAX = 200

WRITE_TESTED_VERSION = "4.2.5"
TEXT_LIMIT = 400
PI_AUTHOR = "pi-roam"
PI_SESSION = "pi-roam"
SOURCES = {"identity": 0.9, "preference": 0.8, "fact": 0.7, "insight": 0.7}
CORRECTION_IMPORTANCE = 0.8
VERACITIES = ("stated", "tool", "inferred")
TAGS_MAX = 8
TAG_LENGTH_MAX = 32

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
    data = home / "profiles" / profile / "mnemosyne" / "data"
    # Hermes keeps a named profile's live database under banks/<profile>/ when profile isolation is on; the
    # pre-isolation file beside it can still exist as a stale leftover, so it is used only when the bank file is absent.
    bank = data / "banks" / profile / "mnemosyne.db"
    return bank if bank.is_file() else data / "mnemosyne.db"


def _load_vec(conn):
    try:
        import sqlite_vec
        conn.enable_load_extension(True)
        sqlite_vec.load(conn)
        conn.enable_load_extension(False)
    except Exception:
        pass  # vector tables need the extension; FTS5 recall works without it


def _new_beam(conn, path):
    beam = object.__new__(_beam.BeamMemory)
    # What BeamMemory.__init__ would set, without its init_beam() DDL and migrations.
    beam.session_id = PI_SESSION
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
    return beam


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
        beam = _new_beam(conn, path)
        _OPEN[profile] = {"key": key, "conn": conn, "beam": beam}
        return beam
    except BadRequest:
        raise
    except Exception as exc:
        raise BadRequest("bridge-error", "%s: %s" % (type(exc).__name__, exc))


_WRITE = {}


def _write_beam(profile):
    """A read-write BeamMemory for profile, cached while its database file stays the same.

    Only the tested Mnemosyne version may write; reads keep working on any version. The database is opened mode=rw so
    a missing one is never created, WAL is left as Hermes set it, and every transaction is short.
    """
    if VERSION != WRITE_TESTED_VERSION:
        raise BadRequest(
            "untested-version",
            "Saving is off: this bridge was tested with Mnemosyne %s and Hermes has %s. Reading still works."
            % (WRITE_TESTED_VERSION, VERSION),
        )
    path = db_path(profile)
    if not path.is_file():
        raise BadRequest("missing-profile", "profile %r has no Mnemosyne database on this machine" % (profile,))
    if _beam is None:
        raise BadRequest("bridge-error", "Mnemosyne could not be loaded: %s" % (IMPORT_ERROR,))
    try:
        st = path.stat()
        key = (st.st_dev, st.st_ino)
        cached = _WRITE.get(profile)
        if cached is not None and cached["key"] == key:
            return cached["beam"]
        if cached is not None:
            try:
                cached["conn"].close()
            except Exception:
                pass
        factory = getattr(_beam, "_BeamConnection", sqlite3.Connection)
        conn = sqlite3.connect(
            "file:%s?mode=rw" % quote(str(path)),
            uri=True,
            check_same_thread=False,
            factory=factory,
            timeout=5.0,
        )
        conn.row_factory = sqlite3.Row
        _load_vec(conn)
        conn.execute("PRAGMA busy_timeout = 5000")
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA secure_delete = ON")
        beam = _new_beam(conn, path)
        _WRITE[profile] = {"key": key, "conn": conn, "beam": beam}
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


def _row_item(row, tier, project=None):
    copied = dict(row)
    copied["tier"] = tier
    channel = str(copied.get("channel_id") or "")
    if project is None:
        project = channel.startswith("project:")
    return _item(copied, bool(project))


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
            row["tier"] = "working" if table == "working_memory" else "episodic"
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


# --- Saving: the rules, refusals and writes -----------------------------------

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
DATE_LIKE_RE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
UUID_RE = re.compile(r"(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")
IBAN_CANDIDATE_RE = re.compile(r"(?i)(?<![A-Z0-9])[A-Z]{2}\d{2}(?:[ .\-]?[A-Z0-9]){11,30}(?![A-Z0-9])")
CARD_CANDIDATE_RE = re.compile(r"(?<![0-9A-Za-z])(?:\d[ .\-]?){13,19}(?![0-9A-Za-z])")
PHONE_PAREN_RE = re.compile(r"(?<![\w+])(?:\+?\d{1,3}[ .\-]?)?\(\d{2,4}\)[ .\-]?\d{3,4}[ .\-]?\d{3,4}(?![\w-])")
PHONE_SEPARATED_RE = re.compile(r"(?<![\w+-])(?:\+\d{1,3}[ .\-])?\d{3}[ .\-]\d{3}[ .\-]\d{4}(?![\w-])")
ACCOUNT_CONTEXT_RE = re.compile(
    r"(?i)\b(?:account|acct|routing|sort[\s-]?code|card)\b\s*(?:number|no\.?|num|#|id)?\s*(?:is|[:=])?\s*(?:\d[ .\-]?){6,}\d"
)
CREDENTIAL_ASSIGN_RE = re.compile(
    r"""(?i)(?<![A-Za-z0-9_])["']?(?:password|passwd|pwd|passphrase|passcode|pass|secret|token|api[_\-\s]?key|access[_\-\s]?key|auth[_\-\s]?token|access[_\-\s]?token|refresh[_\-\s]?token|client[_\-\s]?secret|private[_\-\s]?key|secret[_\-\s]?key|credentials?)["']?\s*(?::|=|->)\s*(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)"""
)
BEARER_RE = re.compile(r"""(?i)\bbearer\s+(?:"[^"]+"|'[^']+'|[A-Za-z0-9._~+/=\-]{6,})""")
SECRET_PATTERNS = (
    ("a private key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("a JSON web token", re.compile(r"\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{5,}")),
    ("a bearer token", BEARER_RE),
    ("an API key", re.compile(r"\b(?:sk|pk|rk)-(?:live-|test-|proj-)?[A-Za-z0-9_\-]{12,}")),
    ("a GitHub token", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})")),
    ("a Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9\-]{10,}")),
    ("an AWS key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("a Google key", re.compile(r"\bAIza[0-9A-Za-z_\-]{20,}")),
    ("a long hex key", re.compile(r"\b[0-9a-fA-F]{32,}\b")),
    (
        "a token",
        re.compile(
            r"(?<![A-Za-z0-9_\-])(?=[A-Za-z0-9_\-]{32,}(?![A-Za-z0-9_\-]))"
            r"(?=[A-Za-z0-9_\-]*[a-z])(?=[A-Za-z0-9_\-]*[A-Z])(?=[A-Za-z0-9_\-]*[0-9])"
            r"[A-Za-z0-9_\-]{32,}"
        ),
    ),
    ("a credential", CREDENTIAL_ASSIGN_RE),
    (
        "a password",
        re.compile(r"(?i)\b(?:password|passwd|pwd|passphrase|passcode)\b\s*(?:is|was|[:=]|->)\s*\S+"),
    ),
    (
        "a secret",
        re.compile(
            r"(?i)\b(?:api[\s_\-]?key|secret|token|access[\s_\-]?key|auth[\s_\-]?token|client[\s_\-]?secret"
            r"|private[\s_\-]?key)\b\s*(?:is|was|[:=])\s*[A-Za-z0-9._\-/+]{8,}={0,2}"
        ),
    ),
)


def _luhn_valid(digits):
    total = 0
    double = False
    for ch in reversed(digits):
        value = ord(ch) - 48
        if double:
            value *= 2
            if value > 9:
                value -= 9
        total += value
        double = not double
    return total % 10 == 0


def _iban_valid(raw):
    compact = re.sub(r"[ .\-]", "", raw).upper()
    if not 15 <= len(compact) <= 34:
        return False
    if not re.match(r"^[A-Z]{2}\d{2}[A-Z0-9]+$", compact):
        return False
    rearranged = compact[4:] + compact[:4]
    digits = "".join(str(ord(ch) - 55) if "A" <= ch <= "Z" else ch for ch in rearranged)
    if not digits.isdigit():
        return False
    return int(digits) % 97 == 1


def _phone_like(rx, text):
    for match in rx.finditer(text):
        digits = re.sub(r"\D", "", match.group(0))
        if 8 <= len(digits) <= 15:
            return True
    return False


def _has_account_number(text):
    """A card, IBAN, account/routing number with context, or phone number; plain numbers stay facts."""
    scrubbed = DATE_LIKE_RE.sub(" ", UUID_RE.sub(" ", text))
    if ACCOUNT_CONTEXT_RE.search(scrubbed):
        return True
    for match in IBAN_CANDIDATE_RE.finditer(scrubbed):
        if _iban_valid(match.group(0)):
            return True
    for match in CARD_CANDIDATE_RE.finditer(scrubbed):
        digits = re.sub(r"[ .\-]", "", match.group(0))
        if 13 <= len(digits) <= 19 and _luhn_valid(digits):
            return True
    return _phone_like(PHONE_PAREN_RE, scrubbed) or _phone_like(PHONE_SEPARATED_RE, scrubbed)


def _secret_problem(text):
    """What makes text look like a secret or personal contact data, or None when it is fine to save."""
    if EMAIL_RE.search(text):
        return "an email address"
    for name, rx in SECRET_PATTERNS:
        if rx.search(text):
            return name
    if _has_account_number(text):
        return "an account, card or phone number"
    return None

def _clean_text(raw):
    if not isinstance(raw, str):
        raise BadRequest("bad-request", "text is required")
    content = " ".join(raw.split())
    if not content:
        raise BadRequest("bad-request", "text is empty")
    if len(content) > TEXT_LIMIT:
        raise BadRequest(
            "too-long",
            "The fact is %d characters; the most is %d. Save one short fact at a time." % (len(content), TEXT_LIMIT),
        )
    problem = _secret_problem(content)
    if problem is not None:
        raise BadRequest(
            "secret",
            "That looks like %s; Pi Roam does not save secrets, passwords, keys, tokens, account or phone numbers "
            "or email addresses." % problem,
        )
    return content


def _require_project_named(content, project):
    if not isinstance(project, str) or not project.strip():
        return
    if project.casefold() not in content.casefold():
        raise BadRequest(
            "missing-project",
            "The fact must name its project \"%s\" in its text, because Hermes shows only the text." % project,
        )


def _parse_valid_until(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise BadRequest("bad-request", "validUntil must be a YYYY-MM-DD date")
    value = value.strip()
    if not DATE_ONLY_RE.match(value):
        raise BadRequest("bad-request", "validUntil must be a YYYY-MM-DD date")
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        raise BadRequest("bad-request", "validUntil is not a real date")
    normalizer = getattr(_beam, "_normalize_valid_until", None)
    return normalizer(value) if callable(normalizer) else value


def _parse_tags(value):
    if value is None:
        return []
    if not isinstance(value, list):
        raise BadRequest("bad-request", "tags must be a list")
    if len(value) > TAGS_MAX:
        raise BadRequest("bad-request", "at most %d tags may be stored" % TAGS_MAX)
    clean = []
    for tag in value:
        if not isinstance(tag, str):
            raise BadRequest("bad-request", "a tag must be text")
        text = " ".join(tag.split())
        if not text:
            continue
        if len(text) > TAG_LENGTH_MAX:
            raise BadRequest("bad-request", "a tag may be at most %d characters" % TAG_LENGTH_MAX)
        problem = _secret_problem(text)
        if problem is not None:
            raise BadRequest("secret", "A tag looks like %s; Pi Roam does not save secrets or email addresses." % problem)
        if text not in clean:
            clean.append(text)
    return clean


def _is_busy(exc):
    message = str(exc).lower()
    return "locked" in message or "busy" in message


def _write_transaction(conn, work):
    try:
        conn.execute("BEGIN IMMEDIATE")
    except sqlite3.OperationalError as exc:
        if _is_busy(exc):
            raise BadRequest("busy", "The Mnemosyne database is busy; try again.")
        raise BadRequest("bridge-error", "%s: %s" % (type(exc).__name__, exc))
    try:
        result = work()
        conn.commit()
        return result
    except BadRequest:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    except sqlite3.OperationalError as exc:
        try:
            conn.rollback()
        except Exception:
            pass
        if _is_busy(exc):
            raise BadRequest("busy", "The Mnemosyne database is busy; try again.")
        raise BadRequest("bridge-error", "%s: %s" % (type(exc).__name__, exc))
    except Exception as exc:
        try:
            conn.rollback()
        except Exception:
            pass
        raise BadRequest("bridge-error", "%s: %s" % (type(exc).__name__, exc))


def _invalidate_cache(conn, operation):
    fn = getattr(_beam, "_invalidate_query_cache_for_conn", None)
    if callable(fn):
        try:
            fn(conn, operation)
        except Exception:
            pass


def _duplicate_row(conn, content, channel):
    """An active duplicate for this project's save, in the same project or not in any project."""
    now = datetime.now(timezone.utc).isoformat()
    row = conn.execute(
        "SELECT id, content, source, timestamp, importance, scope, channel_id, author_id, veracity, pinned "
        "FROM working_memory WHERE lower(trim(content)) = lower(?) AND superseded_by IS NULL "
        "AND (valid_until IS NULL OR julianday(valid_until) > julianday(?)) "
        "AND (channel_id IS NULL OR channel_id NOT LIKE 'project:%' OR channel_id = ?) "
        "ORDER BY CASE WHEN channel_id = ? THEN 0 ELSE 1 END, id LIMIT 1",
        (content, now, channel, channel),
    ).fetchone()
    if row is not None:
        return dict(row), "working_memory"
    row = conn.execute(
        "SELECT id, content, source, timestamp, importance, scope, channel_id, author_id, veracity "
        "FROM episodic_memory WHERE lower(trim(content)) = lower(?) AND superseded_by IS NULL "
        "AND (valid_until IS NULL OR julianday(valid_until) > julianday(?)) "
        "AND (channel_id IS NULL OR channel_id NOT LIKE 'project:%' OR channel_id = ?) "
        "ORDER BY CASE WHEN channel_id = ? THEN 0 ELSE 1 END, id LIMIT 1",
        (content, now, channel, channel),
    ).fetchone()
    if row is not None:
        return dict(row), "episodic_memory"
    return None, None


def _find_any(conn, rid):
    row = conn.execute(
        "SELECT rowid, id, content, source, timestamp, importance, scope, channel_id, author_id, veracity, pinned "
        "FROM working_memory WHERE id = ?",
        (rid,),
    ).fetchone()
    if row is not None:
        return dict(row), "working_memory"
    row = conn.execute(
        "SELECT rowid, id, content, source, timestamp, importance, scope, channel_id, author_id, veracity "
        "FROM episodic_memory WHERE id = ?",
        (rid,),
    ).fetchone()
    if row is not None:
        return dict(row), "episodic_memory"
    return None, None


def _surviving_parent(conn, rid, excluding=None):
    """Whether a parent row with this id still exists in either tier (other than the excluded table)."""
    for table in ("working_memory", "episodic_memory"):
        if table == excluding:
            continue
        if conn.execute("SELECT 1 FROM %s WHERE id = ? LIMIT 1" % table, (rid,)).fetchone() is not None:
            return True
    return False


def _trim_after_write(beam):
    trim = getattr(beam, "_trim_working_memory", None)
    if not callable(trim):
        return
    try:
        # Called inside our open transaction, Mnemosyne isolates the trim in its own savepoint and keeps this write.
        trim()
    except Exception:
        pass


def _new_memory_id(conn, content):
    generator = getattr(_beam, "_generate_id", None)
    if not callable(generator):
        raise BadRequest("bridge-error", "Mnemosyne has no memory id generator")
    for _ in range(5):
        candidate = generator(content)
        if conn.execute("SELECT 1 FROM working_memory WHERE id = ?", (candidate,)).fetchone() is not None:
            continue
        if conn.execute("SELECT 1 FROM episodic_memory WHERE id = ?", (candidate,)).fetchone() is not None:
            continue
        return candidate
    raise BadRequest("bridge-error", "could not make a new fact id")


def op_remember(args):
    profile = args.get("profile")
    project = args.get("project")
    session = args.get("session")
    if not isinstance(project, str) or not project.strip():
        raise BadRequest("no-project", "Saving needs a project: this session is not in a project.")
    project = project.strip()
    content = _clean_text(args.get("text"))
    _require_project_named(content, project)
    source = args.get("source")
    if source not in SOURCES:
        raise BadRequest("bad-request", "source must be identity, preference, fact or insight")
    veracity = args.get("veracity")
    if veracity not in VERACITIES:
        raise BadRequest("bad-request", "veracity must be stated, tool or inferred")
    valid_until = _parse_valid_until(args.get("validUntil"))
    tags = _parse_tags(args.get("tags"))
    channel = "project:" + project
    importance = SOURCES[source]
    metadata = {
        "origin": "pi-roam",
        "pi_session": session if isinstance(session, str) else "",
        "tags": tags,
    }
    beam = _write_beam(profile)
    conn = beam.conn
    trust_tier_fn = getattr(_beam, "_source_to_trust_tier", None)
    trust_tier = trust_tier_fn(source) if callable(trust_tier_fn) else "STATED"
    if trust_tier not in ("STATED", "DERIVED", "EXTERNAL_WRITE", "IMPORTED"):
        trust_tier = "STATED"

    def work():
        duplicate, table = _duplicate_row(conn, content, channel)
        if duplicate is not None:
            pinned = bool(duplicate.get("pinned") or 0) if table == "working_memory" else False
            tier = "working" if table == "working_memory" else "episodic"
            same_project = str(duplicate.get("channel_id") or "") == channel
            return {"duplicate": True, "pinned": pinned, "item": _row_item(duplicate, tier, same_project)}
        now = datetime.now(timezone.utc).replace(tzinfo=None).isoformat()
        memory_id = _new_memory_id(conn, content)
        conn.execute(
            "INSERT INTO working_memory "
            "(id, content, source, timestamp, session_id, importance, metadata_json, valid_until, scope, "
            "author_id, author_type, channel_id, veracity, memory_type, trust_tier, pinned) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
            (
                memory_id,
                content,
                source,
                now,
                PI_SESSION,
                float(importance),
                json.dumps(metadata, ensure_ascii=False),
                valid_until,
                "global",
                PI_AUTHOR,
                None,
                channel,
                veracity,
                None,
                trust_tier,
            ),
        )
        row = conn.execute(
            "SELECT id, content, source, timestamp, importance, scope, channel_id, author_id, veracity, pinned "
            "FROM working_memory WHERE id = ?",
            (memory_id,),
        ).fetchone()
        # Mnemosyne's own working-memory trim runs on writes for this session; pinned rows are exempt from it. Our
        # row is pinned and committed in this transaction, so an aged unpinned pi-roam row is cleaned while it stays.
        _trim_after_write(beam)
        return {"duplicate": False, "pinned": True, "item": _row_item(dict(row), "working", True)}

    result = _write_transaction(conn, work)
    _invalidate_cache(conn, "pi-roam-remember")
    return result


def op_correct(args):
    profile = args.get("profile")
    rid = args.get("id")
    if not isinstance(rid, str) or not rid:
        raise BadRequest("bad-request", "missing id")
    content = _clean_text(args.get("text"))
    veracity = args.get("veracity")
    if veracity is not None and veracity not in VERACITIES:
        raise BadRequest("bad-request", "veracity must be stated, tool or inferred")
    project = args.get("project")
    project = project.strip() if isinstance(project, str) and project.strip() else None
    beam = _write_beam(profile)
    conn = beam.conn

    def work():
        row, table = _find_any(conn, rid)
        if row is None:
            raise BadRequest("not-found", "No fact with id \"%s\" is in Hermes profile \"%s\"." % (rid, profile))
        if str(row.get("author_id") or "") != PI_AUTHOR:
            raise BadRequest(
                "not-ours",
                "Only facts Pi Roam wrote can be corrected; that one came from Hermes. Mark it wrong with a new fact, "
                "or correct it in Hermes.",
            )
        channel = str(row.get("channel_id") or "")
        if channel.startswith("project:"):
            _require_project_named(content, channel[len("project:"):])
        importance = max(float(row.get("importance") or 0.0), CORRECTION_IMPORTANCE)
        next_veracity = str(row.get("veracity") or "unknown") if veracity is None else veracity
        rowid = row.get("rowid")
        conn.execute(
            "UPDATE %s SET content = ?, importance = ?, veracity = ? WHERE id = ? AND author_id = ?" % table,
            (content, importance, next_veracity, rid, PI_AUTHOR),
        )
        # The text changed: drop the tier's vector, and the shared embedding only when no other tier owns the same id.
        if not _surviving_parent(conn, rid, excluding=table):
            try:
                conn.execute("DELETE FROM memory_embeddings WHERE memory_id = ?", (rid,))
            except Exception:
                pass
        if table == "working_memory":
            updated = conn.execute(
                "SELECT id, content, source, timestamp, importance, scope, channel_id, author_id, veracity, pinned "
                "FROM working_memory WHERE id = ?",
                (rid,),
            ).fetchone()
            pinned = bool(updated["pinned"] or 0)
            try:
                conn.execute("DELETE FROM vec_working WHERE rowid = ?", (rowid,))
            except Exception:
                pass
        else:
            updated = conn.execute(
                "SELECT id, content, source, timestamp, importance, scope, channel_id, author_id, veracity "
                "FROM episodic_memory WHERE id = ?",
                (rid,),
            ).fetchone()
            pinned = False
            try:
                conn.execute("UPDATE episodic_memory SET binary_vector = NULL WHERE id = ?", (rid,))
            except Exception:
                pass
            try:
                conn.execute("DELETE FROM vec_episodes WHERE rowid = ?", (rowid,))
            except Exception:
                pass
        project_flag = None
        if project is not None:
            project_flag = str(updated["channel_id"] or "") == ("project:" + project)
        tier = "working" if table == "working_memory" else "episodic"
        return {"pinned": pinned, "item": _row_item(dict(updated), tier, project_flag)}

    result = _write_transaction(conn, work)
    _invalidate_cache(conn, "pi-roam-correct")
    return result


def _cleanup_after_delete(conn, table, rid, rowid):
    # The tier's own vector goes with its row. Shared child rows (annotations, gists, embeddings, derived rows) go only
    # when no parent row with this id remains in either tier.
    vec_table = "vec_working" if table == "working_memory" else "vec_episodes"
    try:
        conn.execute("DELETE FROM %s WHERE rowid = ?" % vec_table, (rowid,))
    except Exception:
        pass
    if _surviving_parent(conn, rid):
        return
    cleanup = getattr(_beam.BeamMemory, "_delete_unambiguous_memory_children", None)
    if callable(cleanup):
        try:
            cleanup(conn, rid)
            return
        except Exception:
            pass
    for sql in (
        "DELETE FROM annotations WHERE memory_id = ?",
        "DELETE FROM memory_embeddings WHERE memory_id = ?",
        "DELETE FROM gists WHERE memory_id = ?",
    ):
        try:
            conn.execute(sql, (rid,))
        except Exception:
            pass
    for name in ("_delete_derived_memory_rows", "_delete_orphaned_legacy_mirror"):
        fn = getattr(_beam.BeamMemory, name, None)
        if callable(fn):
            try:
                fn(conn, rid)
            except Exception:
                pass


def op_forget(args):
    profile = args.get("profile")
    rid = args.get("id")
    if not isinstance(rid, str) or not rid:
        raise BadRequest("bad-request", "missing id")
    beam = _write_beam(profile)
    conn = beam.conn

    def work():
        row, table = _find_any(conn, rid)
        if row is None:
            # Idempotent on purpose: a retry after an unknown outcome (a timeout) succeeds when the first try saved it.
            return {"id": rid}
        if str(row.get("author_id") or "") != PI_AUTHOR:
            raise BadRequest("not-ours", "Only facts Pi Roam wrote can be forgotten; that one came from Hermes.")
        rowid = row.get("rowid")
        conn.execute("DELETE FROM %s WHERE id = ? AND author_id = ?" % table, (rid, PI_AUTHOR))
        _cleanup_after_delete(conn, table, rid, rowid)
        return {"id": rid}

    result = _write_transaction(conn, work)
    _invalidate_cache(conn, "pi-roam-forget")
    return result


HANDLERS = {
    "recall": op_recall,
    "read": op_read,
    "pinned": op_pinned,
    "remember": op_remember,
    "correct": op_correct,
    "forget": op_forget,
}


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
