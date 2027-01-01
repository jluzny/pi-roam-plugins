"""pi-roam-bridge: the companion Hermes plugin for the Pi Roam Hermes bridge.

`hermes -p <profile> pi-roam-bridge` runs a JSON-line bridge on the original stdout.
It uses public Hermes interfaces, except a few internal imports, for memory, learning and skill locks:
  - tools.memory_tool.load_on_disk_store   (built-in memory files and the memory tool)
  - plugins.memory.load_memory_provider    (the configured memory provider; with
                                            agent.memory_manager.MemoryManager, public)
  - agent.memory_manager._redact_for_provider
                                            (Hermes's scrub; a message it changes is not recorded, and without
                                            it nothing is)
  - agent.background_review                 (Hermes's review prompts; without it the plugin uses its own)
  - agent.prompt_builder.SKILLS_GUIDANCE    (Hermes's line about recording skills)
  - tools.skill_usage, tools.skill_manager_tool
                                            (the folder a skill's lock and pin are filed under; `hermes curator
                                            archive` checks no lock)
"""

from __future__ import annotations

import errno
import json
import os
import re
import subprocess
import sys
import threading
from pathlib import Path

DELIM = "\n§\n"
# The one provider whose stored messages can be found and deleted, and how its turn sync writes them: source and start
# of the text. Both must match, as an agent may save a memory of its own under either source.
_DELETABLE = "mnemosyne"
_TURN_ROWS = (("conversation", "[USER] "), ("identity", "[IDENTITY] "))
# How long a recorded message may take to be stored before the client is told it may or may not be.
_RECORD_WAIT = 20
MAX_CONNECTIONS = 8
_CORE_PROVIDER_NAMES = {"", "default", "builtin", "built-in", "none"}

_store_import_tried = False
_store_loader = None
_provider_import_tried = False
_provider_loader = None
_tools_ready = False


def _ok(**kw):
    return {"ok": True, **kw}


def _fail(reason, message):
    return {"ok": False, "reason": reason, "message": str(message)}


class _Deferred:
    def __init__(self, fn):
        self.fn = fn


def _try_store_loader():
    global _store_import_tried, _store_loader
    if not _store_import_tried:
        _store_import_tried = True
        try:
            from tools.memory_tool import load_on_disk_store

            _store_loader = load_on_disk_store
        except Exception:
            _store_loader = None
    return _store_loader


def _try_provider_loader():
    global _provider_import_tried, _provider_loader
    if not _provider_import_tried:
        _provider_import_tried = True
        try:
            from plugins.memory import load_memory_provider

            _provider_loader = load_memory_provider
        except Exception:
            _provider_loader = None
    return _provider_loader


def _ensure_tools():
    global _tools_ready
    if _tools_ready:
        return
    _tools_ready = True
    try:
        from tools.registry import discover_builtin_tools

        discover_builtin_tools()
    except Exception:
        pass


def _hermes_home():
    value = os.environ.get("HERMES_HOME", "").strip()
    return value or str(Path.home() / ".hermes")


def _child_env():
    env = {}
    for key in ("HOME", "HERMES_HOME", "PATH"):
        value = os.environ.get(key)
        if value:
            env[key] = value
    return env


def _load_config():
    try:
        from hermes_cli.config import load_config

        config = load_config()
        return config if isinstance(config, dict) else {}
    except Exception:
        return {}


def _memory_section(config):
    section = config.get("memory") if isinstance(config, dict) else None
    return section if isinstance(section, dict) else {}


def _truthy(value, default):
    if value is None:
        return default
    try:
        from utils import is_truthy_value

        return bool(is_truthy_value(value, default=default))
    except Exception:
        return str(value).strip().lower() in ("1", "true", "yes", "on")


def _config_int(section, key, default):
    try:
        return int(section.get(key, default))
    except Exception:
        return default


def _provider_name(config=None):
    section = _memory_section(_load_config() if config is None else config)
    name = str(section.get("provider", "") or "").strip()
    return "" if name.lower() in _CORE_PROVIDER_NAMES else name


def _version():
    try:
        stamp = Path(sys.argv[0]).resolve().parent / "install-stamp.json"
        data = json.loads(stamp.read_text(encoding="utf-8"))
        return str(data.get("baseVersion") or data.get("displayVersion") or "unknown")
    except Exception:
        return "unknown"


def _parse(raw):
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(raw)
    except Exception:
        return None
    return parsed if isinstance(parsed, dict) else None


def _skill_keys(name):
    """Every name Hermes may have filed a skill's pin or lock under: the name itself and the folder it resolves to."""
    from tools import skill_usage
    from tools.skill_manager_tool import _find_skill

    keys = {name, name.rsplit("/", 1)[-1]}
    found = _find_skill(name)
    if found:
        keys.add(found["path"].name)
    # The folder `curator archive` would move, which is found by the skill's own name.
    folder = skill_usage._find_skill_dir(name)
    if folder:
        keys.add(folder.name)
    return keys


def _archive_refusal(name):
    """Why a skill must not be archived: `curator archive` looks at no lock, and at a pin only under the name given."""
    try:
        from tools import skill_usage

        keys = _skill_keys(name)
        if any(skill_usage.is_locked(key) for key in keys):
            return _fail("locked", f"skill '{name}' is locked by the user")
        if any(skill_usage.get_record(key).get("pinned") for key in keys):
            return _fail("pinned", f"skill '{name}' is pinned")
    except Exception as exc:
        return _fail("refused", f"skill '{name}' is not archived, its lock could not be checked: {type(exc).__name__}: {exc}")
    return None


def _flagged_skills():
    """`locked` and `pinned` by the names skills are listed under, also where Hermes filed them under the folder."""
    flags = {}
    try:
        from tools import skill_usage
        from tools.skill_manager_tool import _find_skill

        for key, record in skill_usage.load_usage().items():
            marked = {flag for flag in ("locked", "pinned") if record.get(flag)}
            if not marked:
                continue
            names = {key}
            found = _find_skill(key)
            if found:
                folder = found["path"]
                names.add(skill_usage.read_skill_name(folder / "SKILL.md", fallback=folder.name))
            for name in names:
                flags.setdefault(name, set()).update(marked)
    except Exception:
        pass
    return flags


def _run_curator(argv):
    return subprocess.run(
        [sys.executable, sys.argv[0], "curator", *argv],
        capture_output=True,
        text=True,
        timeout=90,
        env=_child_env(),
        cwd=os.getcwd(),
    )


def _memory_reason(parsed, error_text):
    low = (error_text or "").lower()
    if parsed.get("staged") or "staged for approval" in low:
        return "held"
    if "no entry matched" in low or "no_match" in low:
        return "outdated"
    if (
        "matched multiple distinct entries" in low
        or "multiple entries matched" in low
        or "times in the matched entry" in low
        or "ambiguous" in low
    ):
        return "ambiguous"
    if (
        "would put memory at" in low
        or "would exceed the limit" in low
        or "exceed the limit" in low
        or "over_budget" in low
        or "free at least" in low
        or "the whole store holds" in low
    ):
        return "over-limit"
    if (
        "cannot be empty" in low
        or "no-op" in low
        or "invalid_args" in low
        or "missing_" in low
    ):
        return "invalid"
    if "disabled" in low:
        return "refused"
    return "refused"


def _skill_read_reason(err):
    low = (err or "").lower()
    if "not found" in low or "no skill" in low:
        return "not-found"
    if "path traversal" in low or "not allowed" in low or "outside" in low or "invalid" in low:
        return "invalid"
    if "disabled" in low:
        return "refused"
    return "refused"


def _skill_change_reason(err):
    low = (err or "").lower()
    if "already exists" in low:
        return "exists"
    if "does not exist" in low or "not found" in low:
        return "not-found"
    if (
        "path traversal" in low
        or "must be under" in low
        or "invalid skill name" in low
        or "invalid category" in low
        or "invalid file" in low
        or "not allowed" in low
    ):
        return "invalid"
    if "could not find a match" in low or "no match for old_string" in low:
        return "outdated"
    if "matches for old_string" in low or "matched multiple" in low or "approximate matches" in low:
        return "ambiguous"
    if "locked by the user" in low or "is locked" in low:
        return "locked"
    if "pinned" in low and ("only deletion" in low or "cannot" in low or "blocked" in low):
        return "pinned"
    if (
        "identical" in low
        or "old_string is empty" in low
        or "new_string is required" in low
        or "content is required" in low
    ):
        return "invalid"
    if "security scan" in low:
        return "refused"
    return "refused"


def _bad_skill_name(name):
    if not isinstance(name, str) or not name or not name.strip():
        return "skill name is required"
    if "\\" in name or name.startswith("/") or name.endswith("/") or any(ch.isspace() for ch in name):
        return f"invalid skill name: {name!r}"
    for part in name.split("/"):
        if not part or part.startswith(".") or part in (".", ".."):
            return f"invalid skill name: {name!r}"
    return None


def _bad_file_path(file_path):
    if file_path is None:
        return None
    if not isinstance(file_path, str) or not file_path.strip():
        return "file path is required"
    if file_path.startswith("/") or file_path.startswith("~") or "\\" in file_path:
        return f"path outside the skill folder: {file_path!r}"
    parts = file_path.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return f"path outside the skill folder: {file_path!r}"
    if parts == ["SKILL.md"]:
        return None
    if len(parts) < 2 or parts[0] not in ("references", "templates", "scripts", "assets"):
        return f"path not allowed (must be under references, templates, scripts or assets): {file_path!r}"
    return None


def _frontmatter_fields(content):
    out = {}
    lines = content.splitlines()
    if not lines or lines[0].strip() != "---":
        return out
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if ":" in line:
            k, v = line.split(":", 1)
            out[k.strip()] = v.strip().strip("\"'")
    return out


BINARY_PROBE_BYTES = 8192


def _is_binary_stream(handle):
    head = handle.read(BINARY_PROBE_BYTES)
    handle.seek(0)
    if b"\x00" in head:
        return True
    try:
        import codecs

        codecs.getincrementaldecoder("utf-8-sig")().decode(head, final=False)
        return False
    except UnicodeDecodeError:
        return True


def open_nofollow_bytes(skill_dir, file_path):
    parts = [part for part in file_path.split("/") if part]
    if not parts or any(part in (".", "..") for part in parts):
        return _fail("invalid", f"path outside the skill folder: {file_path!r}"), None
    expected = Path(skill_dir).resolve()
    root_fd = -1
    current = -1
    try:
        root_fd = os.open(str(skill_dir), os.O_RDONLY | os.O_DIRECTORY)
        actual = None
        try:
            actual = Path(os.readlink(f"/proc/self/fd/{root_fd}"))
        except OSError:
            actual = None
        if actual is not None:
            if actual != expected:
                raise PermissionError("skill folder changed under the read")
        else:
            st_fd = os.fstat(root_fd)
            st_exp = os.stat(expected)
            if st_fd.st_dev != st_exp.st_dev or st_fd.st_ino != st_exp.st_ino:
                raise PermissionError("skill folder changed under the read")
        current = root_fd
        for index, part in enumerate(parts):
            last = index == len(parts) - 1
            flags = os.O_RDONLY | os.O_NOFOLLOW
            if not last:
                flags |= os.O_DIRECTORY
            nxt = os.open(part, flags, dir_fd=current)
            if current == root_fd:
                os.close(root_fd)
                root_fd = -1
            else:
                os.close(current)
            current = nxt
        fd = current
        current = -1
        try:
            handle = os.fdopen(fd, "rb")
        except BaseException:
            os.close(fd)
            raise
        return None, handle
    except FileNotFoundError:
        return _fail("not-found", f"File '{file_path}' not found in skill"), None
    except NotADirectoryError:
        return _fail("invalid", f"not a file: '{file_path}'"), None
    except PermissionError:
        return _fail("invalid", f"cannot read '{file_path}' safely"), None
    except OSError as exc:
        if exc.errno in (errno.ELOOP, errno.ENOTDIR):
            return _fail("invalid", f"cannot read '{file_path}' safely: symlink or not a file"), None
        return _fail("refused", f"could not read '{file_path}': {exc}"), None
    finally:
        if root_fd >= 0:
            try:
                os.close(root_fd)
            except OSError:
                pass
        if current >= 0:
            try:
                os.close(current)
            except OSError:
                pass

def _list_skill_files(skill_dir):
    files = {"SKILL.md"}
    allowed = ("references", "templates", "scripts", "assets")
    try:
        for dirpath, dirnames, filenames in os.walk(skill_dir, followlinks=False):
            dirnames[:] = sorted(
                d
                for d in dirnames
                if not d.startswith(".")
                and d != "__pycache__"
                and not os.path.islink(os.path.join(dirpath, d))
            )
            for name in filenames:
                if name.startswith(".") or os.path.islink(os.path.join(dirpath, name)):
                    continue
                relative = Path(dirpath, name).relative_to(skill_dir).as_posix()
                if relative == "SKILL.md" or ("/" in relative and relative.split("/", 1)[0] in allowed):
                    files.add(relative)
    except (OSError, ValueError):
        pass
    return sorted(files)


def _archive_skill_name(folder_name, frontmatter_name):
    candidates = []
    frontmatter_name = (frontmatter_name or "").strip()
    if frontmatter_name:
        candidates.append(frontmatter_name)
    stripped = re.sub(r"-\d{14}$", "", folder_name)
    if stripped != folder_name:
        candidates.append(stripped)
    candidates.append(folder_name)
    for candidate in candidates:
        if candidate and _bad_skill_name(candidate) is None:
            return candidate
    return ""


class MemorySlot:
    """One memory manager per conversation, shared by the connections of that conversation."""

    __slots__ = ("conversation", "manager", "provider", "provider_error", "refs")

    def __init__(self, conversation):
        self.conversation = conversation
        self.manager = None
        self.provider = None
        self.provider_error = None
        self.refs = 0


class ConnectionState:
    __slots__ = ("name", "conversation")

    def __init__(self, name, conversation):
        self.name = name
        self.conversation = conversation


class Companion:
    def __init__(self, ctx):
        self.ctx = ctx
        self.connections = {}
        self.slots = {}
        self.next_connection = 1

    # -- helpers -------------------------------------------------------------------

    def _profile_name(self):
        try:
            name = self.ctx.profile_name
            if isinstance(name, str) and name:
                return name
        except Exception:
            pass
        return "default"

    def _drop_manager(self, slot):
        if slot.manager is not None:
            try:
                slot.manager.shutdown_all()
            except Exception:
                pass
        slot.manager = None
        slot.provider = None
        slot.provider_error = None

    def shutdown(self):
        for slot in list(self.slots.values()):
            self._drop_manager(slot)
        self.slots.clear()
        self.connections.clear()

    def _info(self):
        config = _load_config()
        section = _memory_section(config)
        memory_limit = _config_int(section, "memory_char_limit", 2200)
        user_limit = _config_int(section, "user_char_limit", 1375)
        files = []
        loader = _try_store_loader()
        if loader is not None:
            try:
                store = loader()
                if store.target_enabled("memory"):
                    files.append("memory")
                if store.target_enabled("user"):
                    files.append("user")
                memory_limit = int(store.memory_char_limit)
                user_limit = int(store.user_char_limit)
            except Exception:
                files = []
        provider_configured = bool(_provider_name(config)) and _try_provider_loader() is not None
        info = {
            "version": _version(),
            "abilities": {
                "files": files,
                "recall": provider_configured,
                "providerTools": provider_configured,
                "skills": True,
                "ageing": "backend",
                "search": True,
                "record": provider_configured,
            },
            "limits": {"memory": memory_limit, "user": user_limit},
        }
        return info

    # -- connections ---------------------------------------------------------------

    def _close_connection(self, name):
        state = self.connections.pop(name, None)
        if state is None:
            return False
        slot = self.slots.get(state.conversation)
        if slot is not None:
            slot.refs -= 1
            if slot.refs <= 0:
                self._drop_manager(slot)
                self.slots.pop(state.conversation, None)
        return True

    def op_open(self, args):
        conversation = str(args.get("conversation") or "")
        if not conversation:
            return _fail("invalid", "open needs a conversation")
        while len(self.connections) >= MAX_CONNECTIONS:
            oldest = next(iter(self.connections))
            self._close_connection(oldest)
        name = f"c{self.next_connection}"
        self.next_connection += 1
        slot = self.slots.get(conversation)
        if slot is None:
            slot = MemorySlot(conversation)
            self.slots[conversation] = slot
        slot.refs += 1
        self.connections[name] = ConnectionState(name, conversation)
        return _ok(connection=name, info=self._info())

    # -- memory --------------------------------------------------------------------

    def _ensure_manager(self, slot):
        if slot.manager is not None:
            return slot.manager
        name = _provider_name()
        if not name:
            slot.provider_error = "no memory provider configured"
            return None
        loader = _try_provider_loader()
        if loader is None:
            slot.provider_error = "internal import plugins.memory.load_memory_provider failed"
            return None
        try:
            provider = loader(name, register_skills=False)
        except Exception as exc:
            slot.provider_error = f"memory provider '{name}' failed to load: {exc}"
            return None
        if provider is None:
            slot.provider_error = f"memory provider '{name}' did not load"
            return None
        try:
            if not provider.is_available():
                slot.provider_error = f"memory provider '{name}' reports unavailable"
                return None
        except Exception as exc:
            slot.provider_error = f"memory provider '{name}' availability check failed: {exc}"
            return None
        manager = None
        try:
            from agent.memory_manager import MemoryManager

            manager = MemoryManager()
            manager.add_provider(provider)
            manager.initialize_all(
                session_id=slot.conversation or "pi-roam-bridge",
                hermes_home=_hermes_home(),
                platform="cli",
                agent_context="primary",
                agent_identity=self._profile_name(),
            )
        except Exception as exc:
            slot.provider_error = f"memory provider '{name}' failed to initialize: {exc}"
            try:
                manager.shutdown_all()
            except Exception:
                pass
            return None
        slot.manager = manager
        slot.provider = provider
        return manager

    def _manager_for(self, conn, purpose, label):
        slot = self.slots.get(conn.conversation)
        if slot is None:
            return None, _fail("refused", "no conversation state")
        if not _provider_name():
            return None, _fail("unsupported", f"no memory provider configured for {purpose}")
        if _try_provider_loader() is None:
            return None, _fail(
                "unavailable",
                f"memory {label} unavailable: internal import plugins.memory.load_memory_provider failed",
            )
        manager = self._ensure_manager(slot)
        if manager is None:
            return None, _fail("unavailable", slot.provider_error or "memory provider unavailable")
        return manager, None

    def op_learning(self, args, conn):
        """What Hermes does to learn with this profile: Like Hermes copies it. Everything is read fresh."""
        config = _load_config()

        def section(name, source=config):
            value = source.get(name) if isinstance(source, dict) else None
            return value if isinstance(value, dict) else {}

        def number(name, key):
            return max(0, _config_int(section(name), key, 10))

        review = section("background_review", section("auxiliary"))
        learning = {
            "prompts": None,
            "memoryEvery": number("memory", "nudge_interval"),
            "skillEvery": number("skills", "creation_nudge_interval"),
            "reviews": _truthy(review.get("enabled"), True),
            "skillApproval": _truthy(section("skills").get("write_approval"), False),
            "memoryGuidance": "",
            "skillGuidance": "",
        }
        try:
            from agent import background_review

            learning["prompts"] = {
                "memory": str(background_review._MEMORY_REVIEW_PROMPT),
                "skill": str(background_review._SKILL_REVIEW_PROMPT),
                "combined": str(background_review._COMBINED_REVIEW_PROMPT),
            }
        except Exception:
            pass
        try:
            from agent.prompt_builder import SKILLS_GUIDANCE

            learning["skillGuidance"] = str(SKILLS_GUIDANCE)
        except Exception:
            pass
        if _provider_name(config):
            try:
                manager, error = self._manager_for(conn, "guidance", "guidance")
                if error is None:
                    learning["memoryGuidance"] = str(manager.build_system_prompt() or "")
            except Exception:
                pass
        return _ok(learning=learning)

    def op_memory_read(self, args, conn):
        loader = _try_store_loader()
        if loader is None:
            return _fail("unavailable", "memory files unavailable: internal import tools.memory_tool.load_on_disk_store failed")
        try:
            store = loader()
            targets = []
            for target in ("memory", "user"):
                if not store.target_enabled(target):
                    continue
                entries = list(store.memory_entries if target == "memory" else store.user_entries)
                used = len(DELIM.join(entries))
                limit = store.memory_char_limit if target == "memory" else store.user_char_limit
                targets.append({"target": target, "entries": entries, "used": used, "limit": int(limit)})
            return _ok(targets=targets)
        except Exception as exc:
            return _fail("unavailable", f"memory read failed: {exc}")

    def op_memory_change(self, args, conn):
        target = args.get("target")
        changes = args.get("changes")
        if target not in ("memory", "user"):
            return _fail("invalid", "target must be 'memory' or 'user'")
        if not isinstance(changes, list):
            return _fail("invalid", "changes must be an array")
        loader = _try_store_loader()
        if loader is None:
            return _fail("unavailable", "memory files unavailable: internal import tools.memory_tool.load_on_disk_store failed")
        ops = []
        for i, c in enumerate(changes):
            if not isinstance(c, dict):
                return _fail("invalid", f"change {i + 1} is not an object")
            do = c.get("do")
            if do == "add":
                if not isinstance(c.get("text"), str):
                    return _fail("invalid", f"change {i + 1}: add needs text")
                ops.append({"action": "add", "content": c["text"]})
            elif do == "patch":
                if not isinstance(c.get("old"), str) or not isinstance(c.get("text"), str):
                    return _fail("invalid", f"change {i + 1}: patch needs old and text")
                ops.append({"action": "patch", "old_text": c["old"], "content": c["text"]})
            elif do == "remove":
                if not isinstance(c.get("old"), str):
                    return _fail("invalid", f"change {i + 1}: remove needs old")
                ops.append({"action": "remove", "old_text": c["old"]})
            else:
                return _fail("invalid", f"change {i + 1}: unknown change {do!r}")
        try:
            store = loader()
            if not store.target_enabled(target):
                label = "USER.md" if target == "user" else "MEMORY.md"
                return _fail("refused", f"Built-in {label} writes are disabled in memory config.")
            if ops:
                _ensure_tools()
                raw = self.ctx.dispatch_tool("memory", {"target": target, "operations": ops}, store=store)
                parsed = _parse(raw)
                if parsed is None:
                    return _fail("refused", f"unexpected memory tool result: {str(raw)[:300]}")
                if parsed.get("staged") and parsed.get("success"):
                    return _fail("held", parsed.get("message") or "memory change staged for approval")
                if not parsed.get("success"):
                    err = str(parsed.get("error") or parsed.get("message") or "memory change failed")
                    return _fail(_memory_reason(parsed, err), err)
            fresh = loader()
            entries = list(fresh.memory_entries if target == "memory" else fresh.user_entries)
            return _ok(used=len(DELIM.join(entries)))
        except Exception as exc:
            return _fail("refused", f"memory change failed: {exc}")

    def op_memory_recall(self, args, conn):
        manager, error = self._manager_for(conn, "recall", "recall")
        if error is not None:
            return error
        slot = self.slots[conn.conversation]
        query = args.get("query")
        if not isinstance(query, str):
            return _fail("invalid", "query must be a string")
        try:
            text = manager.prefetch_all(query, session_id=slot.conversation)
            return _ok(text=text or "")
        except Exception as exc:
            return _fail("unavailable", f"recall failed: {exc}")

    def op_memory_tools(self, args, conn):
        manager, error = self._manager_for(conn, "provider tools", "tools")
        if error is not None:
            return error
        try:
            tools = []
            for schema in manager.get_all_tool_schemas():
                if not isinstance(schema, dict) or not schema.get("name"):
                    continue
                tools.append(
                    {
                        "name": str(schema["name"]),
                        "description": str(schema.get("description") or ""),
                        "parameters": schema.get("parameters") or {"type": "object", "properties": {}},
                    }
                )
            return _ok(tools=tools)
        except Exception as exc:
            return _fail("unavailable", f"memory tools failed: {exc}")

    def op_memory_call(self, args, conn):
        manager, error = self._manager_for(conn, "provider tools", "tools")
        if error is not None:
            return error
        slot = self.slots[conn.conversation]
        name = args.get("name")
        call_args = args.get("args")
        if not isinstance(name, str) or not name:
            return _fail("invalid", "call needs a tool name")
        if call_args is None:
            call_args = {}
        if not isinstance(call_args, dict):
            return _fail("invalid", "call args must be an object")
        try:
            if not manager.has_tool(name):
                return _fail("not-found", f"memory provider tool '{name}' not found")
            raw = manager.handle_tool_call(name, call_args, session_id=slot.conversation)
        except Exception as exc:
            return _fail("refused", f"memory tool '{name}' failed: {exc}")
        parsed = _parse(raw)
        if parsed is None:
            return _ok(value=raw)
        status = str(parsed.get("status") or "")
        if status == "memory_unavailable":
            return _fail("unavailable", parsed.get("error") or parsed.get("reason") or "memory unavailable")
        if status == "staged":
            return _fail("held", parsed.get("message") or "staged for approval")
        if status == "error" or "error" in parsed:
            return _fail("refused", parsed.get("error") or "memory tool error")
        return _ok(value=parsed)

    # -- skills --------------------------------------------------------------------

    def _curator_usage(self):
        try:
            proc = _run_curator(["usage", "--json"])
        except Exception as exc:
            return None, f"hermes curator usage failed to run: {exc}"
        if proc.returncode != 0:
            return None, (proc.stderr or proc.stdout or f"curator usage exited {proc.returncode}").strip()
        text = (proc.stdout or "").strip()
        try:
            data = json.loads(text)
        except Exception:
            start, end = text.find("["), text.rfind("]")
            if start < 0 or end <= start:
                return None, "curator usage did not print JSON"
            try:
                data = json.loads(text[start : end + 1])
            except Exception as exc:
                return None, f"curator usage JSON parse failed: {exc}"
        if not isinstance(data, list):
            return None, "curator usage was not a list"
        return data, None

    def op_skills_list(self, args, conn):
        options = args.get("options")
        archived = bool(options.get("archived")) if isinstance(options, dict) else False
        if archived:
            return self._archived_skills()
        _ensure_tools()
        try:
            raw = self.ctx.dispatch_tool("skills_list", {})
            listed = _parse(raw)
        except Exception as exc:
            return _fail("refused", f"skills_list failed: {exc}")
        if not listed or not listed.get("success"):
            err = (listed or {}).get("error") or str(raw)[:200]
            return _fail("refused", f"skills_list failed: {err}")
        prepared = []
        seen = set()
        for entry in listed.get("skills") or []:
            if not isinstance(entry, dict):
                continue
            name = entry.get("name")
            if not isinstance(name, str) or _bad_skill_name(name) is not None or name in seen:
                continue
            seen.add(name)
            prepared.append(
                {
                    "name": name,
                    "description": str(entry.get("description") or ""),
                    "category": entry.get("category"),
                    "candidates": self._usage_candidates(name),
                }
            )
        return _Deferred(lambda: self._finish_skills_list(prepared))

    def _usage_candidates(self, name):
        candidates = [name]
        if "/" in name:
            candidates.append(name.rsplit("/", 1)[-1])
            skill_dir = self._skill_dir_for(name)
            if skill_dir:
                candidates.append(Path(skill_dir).name)
                failure, handle = open_nofollow_bytes(skill_dir, "SKILL.md")
                if failure is None:
                    with handle:
                        text = handle.read().decode("utf-8-sig", errors="replace")
                    declared = _frontmatter_fields(text).get("name", "").strip()
                    if declared:
                        candidates.insert(1, declared)
        return candidates

    def _finish_skills_list(self, prepared):
        rows, err = self._curator_usage()
        if rows is None:
            return _fail("refused", err or "curator usage failed")
        rows_by_name = {}
        for row in rows:
            if isinstance(row, dict) and isinstance(row.get("name"), str):
                rows_by_name[row["name"]] = row
        flags = _flagged_skills()
        skills = []
        for entry in prepared:
            row = {}
            marked = set().union(*(flags.get(key, ()) for key in entry["candidates"]))
            for key in entry["candidates"]:
                found = rows_by_name.get(key)
                if isinstance(found, dict):
                    row = found
                    break
            item = {
                "name": entry["name"],
                "description": entry["description"],
                "state": str(row.get("state") or "active"),
                "pinned": bool(row.get("pinned")) or "pinned" in marked,
                "locked": bool(row.get("locked")) or "locked" in marked,
                "managed": row.get("created_by") == "agent" or bool(row.get("agent_created")),
                "uses": int(row.get("use_count") or 0),
            }
            if entry.get("category"):
                item["category"] = str(entry["category"])
            if row.get("last_used_at"):
                item["lastUsed"] = str(row["last_used_at"])
            skills.append(item)
        return _ok(skills=skills)

    def _archived_skills(self):
        root = Path(_hermes_home()) / "skills" / ".archive"
        if not root.is_dir():
            return _ok(skills=[])
        skills = []
        seen = set()
        try:
            paths = sorted(root.rglob("SKILL.md"))
        except OSError as exc:
            return _fail("refused", f"could not list archived skills: {exc}")
        for skill_md in paths:
            failure, handle = open_nofollow_bytes(str(skill_md.parent), "SKILL.md")
            if failure is not None:
                continue
            with handle:
                text = handle.read().decode("utf-8-sig", errors="replace")
            fields = _frontmatter_fields(text)
            name = _archive_skill_name(skill_md.parent.name, fields.get("name", ""))
            if not name or name in seen:
                continue
            seen.add(name)
            skills.append(
                {
                    "name": name,
                    "description": str(fields.get("description", "")),
                    "state": "archived",
                    "pinned": False,
                    "locked": False,
                    "managed": False,
                    "uses": 0,
                }
            )
        return _ok(skills=skills)

    def op_skills_read(self, args, conn):
        name = args.get("name")
        file_path = args.get("file")
        bad = _bad_skill_name(name)
        if bad:
            return _fail("invalid", bad)
        if file_path is not None and not isinstance(file_path, str):
            return _fail("invalid", "file must be a string")
        bad = _bad_file_path(file_path)
        if bad:
            return _fail("invalid", bad)
        target_file = file_path if file_path is not None else "SKILL.md"
        skill_dir = self._skill_dir_for(name)
        content = None
        files = []
        if skill_dir:
            failure, handle = open_nofollow_bytes(skill_dir, target_file)
            if failure is not None:
                return failure
            files = _list_skill_files(skill_dir)
            with handle:
                if _is_binary_stream(handle):
                    size = os.fstat(handle.fileno()).st_size
                    content = f"[Binary file: {Path(target_file).name}, size: {size} bytes]"
                else:
                    handle.seek(0)
                    data = handle.read()
                    try:
                        text = data.decode("utf-8-sig")
                    except UnicodeDecodeError:
                        content = f"[Binary file: {Path(target_file).name}, size: {len(data)} bytes]"
                    else:
                        if "\x00" in text:
                            content = f"[Binary file: {Path(target_file).name}, size: {len(data)} bytes]"
                        else:
                            content = text
        _ensure_tools()
        try:
            raw = self.ctx.dispatch_tool("skill_view", {"name": name, "file_path": target_file})
        except Exception as exc:
            return _fail("refused", f"skill_view failed: {exc}")
        parsed = _parse(raw)
        if parsed is None:
            return _fail("refused", f"unexpected skill_view result: {str(raw)[:200]}")
        if not parsed.get("success"):
            err = str(parsed.get("error") or "skill not found")
            return _fail(_skill_read_reason(err), err)
        if content is None:
            content = str(parsed.get("content") or "")
        out = _ok(content=content, files=files)
        if skill_dir:
            out["folder"] = skill_dir
        return out

    def _skill_dir_for(self, name):
        try:
            from tools.skills_tool import locate_skill, skill_search_dirs

            roots, _active = skill_search_dirs()
            error, skill_dir, _skill_md = locate_skill(name, None, roots)
            if error is None and skill_dir is not None:
                return str(skill_dir)
        except Exception:
            pass
        return None

    def _check_skill_file_target(self, name, file_path):
        skill_dir = self._skill_dir_for(name)
        if not skill_dir:
            return None
        failure, handle = open_nofollow_bytes(skill_dir, file_path)
        if failure is not None:
            if failure.get("reason") == "not-found":
                return None
            return failure
        with handle:
            binary = _is_binary_stream(handle)
        if binary:
            return _fail("invalid", f"cannot replace or remove binary file '{file_path}'")
        return None

    def op_skills_change(self, args, conn):
        changes = args.get("changes")
        if not isinstance(changes, list):
            return _fail("invalid", "changes must be an array")
        ops = []
        file_targets = []
        for i, c in enumerate(changes):
            if not isinstance(c, dict):
                return _fail("invalid", f"change {i + 1} is not an object")
            do = c.get("do")
            bad = _bad_skill_name(c.get("name"))
            if bad:
                return _fail("invalid", f"change {i + 1}: {bad}")
            if do in ("write-file", "remove-file"):
                bad = _bad_file_path(c.get("file"))
                if bad:
                    return _fail("invalid", f"change {i + 1}: {bad}")
            elif do == "patch" and c.get("file") is not None:
                bad = _bad_file_path(c.get("file"))
                if bad:
                    return _fail("invalid", f"change {i + 1}: {bad}")
            if do == "create":
                op = {"action": "create", "name": c.get("name"), "content": c.get("content")}
                if c.get("category"):
                    op["category"] = c.get("category")
                ops.append(op)
            elif do == "patch":
                op = {
                    "action": "patch",
                    "name": c.get("name"),
                    "old_string": c.get("old"),
                    "new_string": c.get("text"),
                }
                if c.get("file") is not None:
                    op["file_path"] = c.get("file")
                ops.append(op)
                file_targets.append((c.get("name"), c.get("file") if c.get("file") is not None else "SKILL.md"))
            elif do == "write-file":
                ops.append(
                    {
                        "action": "write_file",
                        "name": c.get("name"),
                        "file_path": c.get("file"),
                        "file_content": c.get("content"),
                    }
                )
                file_targets.append((c.get("name"), c.get("file")))
            elif do == "remove-file":
                ops.append(
                    {
                        "action": "remove_file",
                        "name": c.get("name"),
                        "file_path": c.get("file"),
                    }
                )
                file_targets.append((c.get("name"), c.get("file")))
            else:
                return _fail("invalid", f"change {i + 1}: unknown change {do!r}")
        for name, target_file in file_targets:
            if not isinstance(target_file, str):
                continue
            unsafe = self._check_skill_file_target(name, target_file)
            if unsafe is not None:
                return unsafe
        if not ops:
            return _ok()
        _ensure_tools()
        try:
            raw = self.ctx.dispatch_tool("skill_manage", {"operations": ops})
        except Exception as exc:
            return _fail("refused", f"skill_manage failed: {exc}")
        parsed = _parse(raw)
        if parsed is None:
            return _fail("refused", f"unexpected skill_manage result: {str(raw)[:300]}")
        if parsed.get("staged"):
            return _fail("held", parsed.get("message") or "skill change staged for approval")
        if not parsed.get("success"):
            err = str(parsed.get("error") or parsed.get("message") or "skill change failed")
            return _fail(_skill_change_reason(err), err)
        return _ok()

    def op_skills_mark(self, args, conn):
        name = args.get("name")
        mark = args.get("mark")
        marks = {"pin", "unpin", "lock", "unlock", "adopt", "archive", "restore"}
        if mark not in marks:
            return _fail("invalid", f"unknown mark {mark!r}")
        bad = _bad_skill_name(name)
        if bad:
            return _fail("invalid", bad)
        return _Deferred(lambda: self._finish_skills_mark(name, mark))

    def _finish_skills_mark(self, name, mark):
        if mark == "archive":
            refusal = _archive_refusal(name)
            if refusal is not None:
                return refusal
        try:
            proc = _run_curator([mark, name])
        except Exception as exc:
            return _fail("refused", f"hermes curator {mark} failed to run: {exc}")
        if proc.returncode == 0:
            return _ok()
        message = " ".join(part.strip() for part in (proc.stderr, proc.stdout) if part and part.strip()).strip()
        low = message.lower()
        if "not found" in low or "no skill named" in low or "no skill" in low:
            return _fail("not-found", message or f"skill '{name}' not found")
        if "pinned" in low:
            return _fail("pinned", message)
        if "locked" in low:
            return _fail("locked", message)
        return _fail("refused", message or f"hermes curator {mark} exited {proc.returncode}")

    def op_skills_maintain(self, args, conn):
        return _fail("unsupported", "Hermes ages skills itself (ageing: backend)")

    # -- sessions ------------------------------------------------------------------

    def _hit_from_message_list(self, messages):
        out = []
        for m in messages or []:
            if not isinstance(m, dict):
                continue
            content = m.get("content")
            if content is None:
                content = m.get("text")
            out.append(
                {
                    "id": str(m.get("id")),
                    "role": str(m.get("role") or ""),
                    "text": "" if content is None else str(content),
                }
            )
        return out

    def op_sessions_search(self, args, conn):
        ask = args.get("ask")
        if not isinstance(ask, dict):
            ask = args
        if isinstance(ask.get("query"), str):
            tool_args = {"query": ask["query"], "detail": "full", "limit": 10}
        elif "session" in ask and "around" in ask:
            try:
                mid = int(ask["around"])
            except Exception:
                return _fail("invalid", "around must be a message id")
            tool_args = {"session_id": str(ask["session"]), "around_message_id": mid, "window": 5}
        else:
            return _fail("invalid", "sessions.search needs {query} or {session, around}")
        _ensure_tools()
        try:
            raw = self.ctx.dispatch_tool("session_search", tool_args)
        except Exception as exc:
            return _fail("refused", f"session_search failed: {exc}")
        parsed = _parse(raw)
        if parsed is None:
            return _fail("refused", f"unexpected session_search result: {str(raw)[:300]}")
        if parsed.get("success") is False:
            err = str(parsed.get("error") or "session search failed")
            return _fail("not-found" if "not found" in err.lower() else "refused", err)
        if isinstance(parsed.get("results"), list):
            hits = []
            for row in parsed["results"]:
                if not isinstance(row, dict):
                    continue
                hit = {
                    "session": str(row.get("session_id") or ""),
                    "at": str(row.get("when") or ""),
                    "snippet": str(row.get("snippet") or ""),
                    "messages": self._hit_from_message_list(row.get("messages")),
                }
                if row.get("title"):
                    hit["title"] = str(row["title"])
                hits.append(hit)
            return _ok(hits=hits)
        if parsed.get("mode") == "scroll":
            hit = {
                "session": str(parsed.get("session_id") or tool_args.get("session_id") or ""),
                "at": "",
                "snippet": "",
                "messages": self._hit_from_message_list(parsed.get("messages")),
            }
            return _ok(hits=[hit])
        return _ok(hits=[])

    def op_sessions_record(self, args, conn):
        """Hands one message a person typed to the memory provider, as Hermes does after a turn, without a reply."""
        turn = args.get("turn")
        turn = turn if isinstance(turn, dict) else {}
        messages = turn.get("messages")
        first = messages[0] if isinstance(messages, list) and messages else None
        text = first.get("text") if isinstance(first, dict) else None
        if not isinstance(text, str) or not text.strip():
            return _fail("invalid", "record needs one message with text")
        number = turn.get("turn")
        number = number if isinstance(number, int) and number > 0 else 1
        # The provider's turn sync ignores this setting, so nothing is handed to it while writes are held.
        if _truthy(_memory_section(_load_config()).get("write_approval"), False):
            return _fail("held", "Hermes holds memory writes for approval, so messages are not recorded")
        try:
            from agent.memory_manager import _redact_for_provider

            if _redact_for_provider(text) != text:
                return _ok(recorded=False)
        except Exception:
            return _fail("unavailable", "Hermes's scrub of secrets is not available, so nothing is recorded")
        manager, error = self._manager_for(conn, "recording", "recording")
        if error is not None:
            return error
        session = self.slots[conn.conversation].conversation

        def run():
            manager.on_turn_start(number, text)
            manager.sync_all(text, "", session_id=session)
            if not manager.flush_pending(timeout=_RECORD_WAIT):
                return _fail("uncertain", "the memory provider did not answer in time")
            return _ok(recorded=True)

        return _Deferred(run)

    def op_sessions_forget(self, args, conn):
        """Removes what recording stored for this connection's conversation, summaries of it included."""
        if args.get("conversation") != conn.conversation:
            return _fail("invalid", "forget takes the connection's own conversation")
        if _provider_name() != _DELETABLE:
            return _fail("unsupported", "deleting recorded messages is not available for this memory provider")
        manager, error = self._manager_for(conn, "recording", "deletion")
        if error is not None:
            return error
        slot = self.slots[conn.conversation]
        try:
            manager.flush_pending(timeout=_RECORD_WAIT)
            left = self._recorded_ids(slot.provider)
            for memory_id in left:
                manager.handle_tool_call("mnemosyne_forget", {"memory_id": memory_id}, session_id=slot.conversation)
            left = self._recorded_ids(slot.provider)
        except Exception as exc:
            return _fail("refused", f"deleting failed: {type(exc).__name__}: {exc}")
        if left:
            return _fail("refused", f"{len(left)} recorded entries could not be deleted")
        return _ok()

    def _recorded_ids(self, provider):
        """The ids of this conversation's recorded rows and of the summaries made from them."""
        import sqlite3

        beam = provider._beam
        session = provider._session_id
        written = " OR ".join("(source = ? AND substr(content, 1, ?) = ?)" for _ in _TURN_ROWS)
        values = [value for source, start in _TURN_ROWS for value in (source, len(start), start)]
        db = sqlite3.connect(Path(beam.db_path).resolve().as_uri() + "?mode=ro", uri=True, timeout=10)
        try:
            ids = set()
            for table in ("working_memory", "episodic_memory"):
                query = f"SELECT id FROM {table} WHERE session_id = ? AND ({written})"
                ids.update(str(row[0]) for row in db.execute(query, (session, *values)))
            if not ids:
                return []
            summaries = db.execute(
                "SELECT id, COALESCE(summary_of, '') || ' ' || COALESCE(metadata_json, '') FROM episodic_memory "
                "WHERE session_id = ?",
                (session,),
            ).fetchall()
        finally:
            db.close()
        # A summary goes first: once its originals are gone nothing would say what it was made from.
        made = [str(key) for key, sources in summaries if str(key) not in ids and any(i in sources for i in ids)]
        return made + sorted(ids)

    def handle(self, op, args, connection=None):
        if op == "open":
            return self.op_open(args)
        if not isinstance(connection, str) or connection not in self.connections:
            if not connection:
                return _fail("not-found", "request needs a connection")
            return _fail("not-found", f"unknown connection {connection!r}")
        if op == "close":
            self._close_connection(connection)
            return _ok()
        conn = self.connections[connection]
        table = {
            "learning": self.op_learning,
            "memory.read": self.op_memory_read,
            "memory.change": self.op_memory_change,
            "memory.recall": self.op_memory_recall,
            "memory.tools": self.op_memory_tools,
            "memory.call": self.op_memory_call,
            "skills.list": self.op_skills_list,
            "skills.read": self.op_skills_read,
            "skills.change": self.op_skills_change,
            "skills.mark": self.op_skills_mark,
            "skills.maintain": self.op_skills_maintain,
            "sessions.search": self.op_sessions_search,
            "sessions.record": self.op_sessions_record,
            "sessions.forget": self.op_sessions_forget,
        }
        fn = table.get(op)
        if fn is None:
            return _fail("unsupported", f"unknown operation {op!r}")
        return fn(args, conn)


def _run_cli(ctx, args):
    # Keep the original stdout for the protocol and point stdout at stderr: Hermes and
    # providers print, and those lines must never reach the protocol channel.
    proto_fd = os.dup(1)
    os.dup2(2, 1)
    proto = os.fdopen(proto_fd, "w", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr
    proto_lock = threading.Lock()
    threads = []

    def send(payload):
        with proto_lock:
            proto.write(json.dumps(payload, ensure_ascii=False) + "\n")
            proto.flush()

    def run_deferred(req_id, deferred):
        try:
            result = deferred.fn()
        except Exception as exc:
            result = _fail("refused", f"{type(exc).__name__}: {exc}")
        try:
            send({"id": req_id, "result": result})
        except Exception:
            pass

    companion = Companion(ctx)
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            deferred = None
            try:
                msg = json.loads(line)
                if not isinstance(msg, dict):
                    raise ValueError("not an object")
                req_id = msg.get("id")
                op = str(msg.get("op") or "")
                raw_connection = msg.get("connection")
                connection = raw_connection if isinstance(raw_connection, str) else None
                a = msg.get("args") if isinstance(msg.get("args"), dict) else {}
                send({"id": req_id, "started": True})
                try:
                    res = companion.handle(op, a, connection)
                except Exception as exc:
                    res = _fail("refused", f"{type(exc).__name__}: {exc}")
            except Exception as exc:
                req_id = None
                res = _fail("invalid", f"bad request: {exc}")
            if isinstance(res, _Deferred):
                deferred = res
                worker = threading.Thread(target=run_deferred, args=(req_id, deferred), daemon=False)
                threads.append(worker)
                worker.start()
            else:
                send({"id": req_id, "result": res})
        for worker in threads:
            worker.join()
    finally:
        try:
            companion.shutdown()
        except Exception:
            pass
        try:
            proto.close()
        except Exception:
            pass
    return 0

def register(ctx):
    def _setup(subparser):
        return None

    def _handler(args):
        return _run_cli(ctx, args)

    ctx.register_cli_command(
        name="pi-roam-bridge",
        help="Run the Pi Roam hermes-bridge companion bridge (JSON lines on stdin/stdout)",
        setup_fn=_setup,
        handler_fn=_handler,
    )
