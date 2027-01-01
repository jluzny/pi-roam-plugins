#!/usr/bin/env python3
"""A scripted OpenAI-compatible model on 127.0.0.1:18081 (for the sandbox tests only).

It records every request to /proof/model-requests.jsonl, so checks can see what
the gateway sent. A user message starting with ``GW_SCRIPT `` carries a JSON
object {"calls": [{"name": ..., "arguments": {...}}, ...]}; the model answers
those calls as OpenAI tool calls. Everything else gets a short text reply.
All data here is invented; the sandbox has no network beyond its loopback.
"""

from __future__ import annotations

import json
import os
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(os.environ.get("PROOF_DIR", "/proof"))
REQ_LOG = ROOT / "model-requests.jsonl"
EVENT_LOG = ROOT / "model-events.log"


def _append(path: Path, record: dict) -> None:
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")
        f.flush()


def _text_reply(messages: list) -> str:
    last_user = ""
    for m in reversed(messages):
        if isinstance(m, dict) and m.get("role") == "user":
            content = m.get("content")
            if isinstance(content, str):
                last_user = content
            break
    return f"FAKE-MODEL-ACK {last_user[:200]}"


def _scripted_calls(messages: list):
    for m in reversed(messages):
        if not isinstance(m, dict) or m.get("role") != "user":
            continue
        content = m.get("content")
        if not isinstance(content, str) or not content.startswith("GW_SCRIPT "):
            return None
        try:
            data = json.loads(content[len("GW_SCRIPT "):])
        except Exception:
            return None
        calls = data.get("calls") if isinstance(data, dict) else None
        if not isinstance(calls, list):
            return None
        out = []
        for c in calls:
            if not isinstance(c, dict) or not c.get("name"):
                continue
            out.append({
                "id": "call_" + uuid.uuid4().hex[:16],
                "type": "function",
                "function": {"name": str(c["name"]), "arguments": json.dumps(c.get("arguments") or {}, ensure_ascii=False)},
            })
        return out or None
    return None


def _response_parts(messages: list):
    """(content, tool_calls, finish_reason)."""
    last = messages[-1] if messages else {}
    if isinstance(last, dict) and last.get("role") == "tool":
        return "tool calls done", None, "stop"
    calls = _scripted_calls(messages)
    if calls:
        return None, calls, "tool_calls"
    return _text_reply(messages), None, "stop"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # keep request logging quiet; the sandbox captures stderr
        return

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.rstrip("/") in ("/v1/models", "/models"):
            self._json(200, {"object": "list", "data": [{"id": "fake-model", "object": "model", "owned_by": "proof"}]})
        else:
            self._json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            self._json(400, {"error": {"message": "invalid json"}})
            return
        if not self.path.rstrip("/").endswith("/chat/completions"):
            self._json(404, {"error": {"message": "not found"}})
            return
        messages = body.get("messages") or []
        stream = bool(body.get("stream"))
        model = str(body.get("model") or "fake-model")
        tools = []
        for t in body.get("tools") or []:
            if isinstance(t, dict) and isinstance(t.get("function"), dict):
                tools.append(t["function"].get("name"))
        _append(REQ_LOG, {
            "t": time.time(),
            "model": model,
            "stream": stream,
            "tools": tools,
            "messages": messages,
        })
        content, tool_calls, finish_reason = _response_parts(messages)
        if tool_calls:
            _append(EVENT_LOG, {
                "t": time.time(),
                "kind": "scripted",
                "calls": [c["function"]["name"] for c in tool_calls],
                "count": len(tool_calls),
            })
        cid = "chatcmpl-fake-" + uuid.uuid4().hex[:16]
        created = int(time.time())
        usage = {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}
        if not stream:
            message = {"role": "assistant", "content": content}
            if tool_calls:
                message["tool_calls"] = tool_calls
            self._json(200, {
                "id": cid, "object": "chat.completion", "created": created, "model": model,
                "choices": [{"index": 0, "message": message, "finish_reason": finish_reason}],
                "usage": usage,
            })
            return
        # Streaming SSE: role chunk, content or tool call chunks, finish chunk, [DONE].
        frames = []
        delta_role = {"role": "assistant", "content": "" if not tool_calls else None}
        frames.append({
            "id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
            "choices": [{"index": 0, "delta": delta_role, "finish_reason": None}],
        })
        if tool_calls:
            delta_calls = []
            for i, c in enumerate(tool_calls):
                delta_calls.append({
                    "index": i, "id": c["id"], "type": "function",
                    "function": {"name": c["function"]["name"], "arguments": c["function"]["arguments"]},
                })
            frames.append({
                "id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                "choices": [{"index": 0, "delta": {"tool_calls": delta_calls}, "finish_reason": None}],
            })
        elif content:
            frames.append({
                "id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                "choices": [{"index": 0, "delta": {"content": content}, "finish_reason": None}],
            })
        frames.append({
            "id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
            "choices": [{"index": 0, "delta": {}, "finish_reason": finish_reason}],
            "usage": usage,
        })
        payload = "".join(f"data: {json.dumps(f, ensure_ascii=False)}\n\n" for f in frames) + "data: [DONE]\n\n"
        data = payload.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 18081), Handler)
    server.serve_forever()
