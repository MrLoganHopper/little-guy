"""A small MCP client for remote servers ("Streamable HTTP" transport).

Written with the standard library only, so it installs anywhere (including
Windows on ARM) and never breaks on SDK upgrades. It supports what Little
Guy needs: initialize, list tools (with paging) and call tools. Servers may
answer with plain JSON or with a Server-Sent Events stream; both work.
"""
from __future__ import annotations

import itertools
import json
import threading
import urllib.error
import urllib.request
from typing import Any

from . import __version__

PROTOCOL_VERSION = "2025-06-18"


class MCPError(Exception):
    pass


class MCPServer:
    def __init__(self, name: str, url: str, headers: dict[str, str] | None = None, timeout: float = 30) -> None:
        self.name = name
        self.url = url
        self.headers = dict(headers or {})
        self.timeout = timeout
        self.session_id: str | None = None
        self.protocol_version = PROTOCOL_VERSION
        self.server_info: dict[str, Any] = {}
        self._ids = itertools.count(1)
        self._lock = threading.Lock()
        self._ready = False

    # ----- transport ---------------------------------------------------------
    def _request_headers(self) -> dict[str, str]:
        h = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "User-Agent": f"little-guy/{__version__}",
            **self.headers,
        }
        if self.session_id:
            h["Mcp-Session-Id"] = self.session_id
        if self._ready:
            h["MCP-Protocol-Version"] = self.protocol_version
        return h

    def _post(self, payload: dict[str, Any]) -> dict[str, Any] | None:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(self.url, data=data, method="POST", headers=self._request_headers())
        try:
            resp = urllib.request.urlopen(req, timeout=self.timeout)
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", "replace")[:400]
            if exc.code == 404 and self.session_id:
                raise _SessionExpired() from exc
            if exc.code in (401, 403):
                challenge = exc.headers.get("WWW-Authenticate", "") if exc.headers else ""
                kind = ("it expects an OAuth sign-in (like ChatGPT's connector flow)"
                        if "resource_metadata" in challenge or "Bearer" in challenge else "check the key or token")
                raise MCPError(f"{self.name}: not authorized ({exc.code}); {kind}. "
                               f"{challenge[:200]} {body}".strip()) from exc
            raise MCPError(f"{self.name}: HTTP {exc.code}. {body}") from exc
        except urllib.error.URLError as exc:
            raise MCPError(f"{self.name}: can't reach {self.url} ({exc.reason}). "
                           "Is the server running, and is this laptop on Tailscale?") from exc
        except TimeoutError as exc:
            raise MCPError(f"{self.name}: timed out after {self.timeout:.0f}s") from exc

        with resp:
            sid = resp.headers.get("Mcp-Session-Id")
            if sid:
                self.session_id = sid
            if "id" not in payload:  # notification: server answers 202 with no body
                return None
            ctype = resp.headers.get("Content-Type", "")
            if "text/event-stream" in ctype:
                return self._read_sse(resp, payload["id"])
            raw = resp.read().decode("utf-8", "replace").strip()
            if not raw:
                raise MCPError(f"{self.name}: empty reply")
            return _pick_response(json.loads(raw), payload["id"])

    def _read_sse(self, resp: Any, want_id: int) -> dict[str, Any]:
        data_lines: list[str] = []
        for raw in resp:
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if line.startswith("data:"):
                data_lines.append(line[5:].lstrip())
                continue
            if line == "" and data_lines:
                try:
                    msg = json.loads("\n".join(data_lines))
                except json.JSONDecodeError:
                    msg = None
                data_lines = []
                found = _pick_response(msg, want_id) if msg is not None else None
                if found is not None:
                    return found
        if data_lines:
            found = _pick_response(json.loads("\n".join(data_lines)), want_id)
            if found is not None:
                return found
        raise MCPError(f"{self.name}: stream ended without a reply")

    def _rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"jsonrpc": "2.0", "id": next(self._ids), "method": method}
        if params is not None:
            payload["params"] = params
        msg = self._post(payload)
        assert msg is not None
        if "error" in msg:
            err = msg["error"] or {}
            raise MCPError(f"{self.name}: {err.get('message', 'error')} ({err.get('code', '?')})")
        return msg.get("result") or {}

    def _notify(self, method: str) -> None:
        self._post({"jsonrpc": "2.0", "method": method})

    # ----- protocol ---------------------------------------------------------------
    def _initialize(self) -> None:
        self.session_id = None
        self._ready = False
        result = self._rpc("initialize", {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {"name": "little-guy", "version": __version__},
        })
        self.protocol_version = str(result.get("protocolVersion") or PROTOCOL_VERSION)
        self.server_info = result.get("serverInfo") or {}
        self._ready = True
        try:
            self._notify("notifications/initialized")
        except MCPError:
            pass  # some servers don't care

    def _with_session(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        with self._lock:
            if not self._ready:
                self._initialize()
            try:
                return self._rpc(method, params)
            except _SessionExpired:
                self._initialize()
                return self._rpc(method, params)

    def list_tools(self) -> list[dict[str, Any]]:
        tools: list[dict[str, Any]] = []
        cursor: str | None = None
        for _ in range(20):  # paging guard
            result = self._with_session("tools/list", {"cursor": cursor} if cursor else {})
            tools.extend(result.get("tools") or [])
            cursor = result.get("nextCursor")
            if not cursor:
                break
        return tools

    def call_tool(self, name: str, arguments: dict[str, Any]) -> tuple[str, bool]:
        result = self._with_session("tools/call", {"name": name, "arguments": arguments or {}})
        return content_to_text(result), bool(result.get("isError"))


class _SessionExpired(MCPError):
    pass


def _pick_response(msg: Any, want_id: int) -> dict[str, Any] | None:
    """Find the JSON-RPC response for our id (ignores server notifications)."""
    items = msg if isinstance(msg, list) else [msg]
    for item in items:
        if isinstance(item, dict) and item.get("id") == want_id and ("result" in item or "error" in item):
            return item
    return None


def content_to_text(result: dict[str, Any], limit: int = 40000) -> str:
    parts: list[str] = []
    for c in result.get("content") or []:
        kind = c.get("type")
        if kind == "text":
            parts.append(str(c.get("text", "")))
        elif kind == "resource":
            res = c.get("resource") or {}
            parts.append(str(res.get("text") or f"[resource {res.get('uri', '')}]"))
        elif kind == "resource_link":
            parts.append(f"[link {c.get('name', '')}: {c.get('uri', '')}]")
        elif kind in ("image", "audio"):
            parts.append(f"[{kind} omitted]")
    if not parts and result.get("structuredContent") is not None:
        parts.append(json.dumps(result["structuredContent"], ensure_ascii=False))
    text = "\n".join(parts).strip()
    if len(text) > limit:
        text = text[:limit] + f"\n...[truncated {len(text) - limit} characters]"
    return text
