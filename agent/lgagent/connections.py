"""Your MCP servers, as listed in customize/connections.jsonc.

Secrets (tokens, API keys, private URLs) stay in agent/.env and are pulled
in with ${NAME}, so the connections file itself is safe to share or commit.

Every tool call is classified as a READ or a WRITE. Writes (send, create,
delete, submit, ...) follow the server's "writes" policy:
    "confirm"  Little Guy asks you first, every time (default)
    "block"    never allowed
    "allow"    no question asked (only for servers you fully trust)
Anything that can't be classified counts as a write. Generic verbs like
"execute" or "run" are neutral: what they execute decides.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from dataclasses import dataclass, field
from fnmatch import fnmatch
from pathlib import Path
from typing import Any

from . import jsonc
from .mcp_client import MCPError, MCPServer
from .protocol import log

_ENV_REF = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
_IDENT = re.compile(r"^[A-Za-z][A-Za-z0-9_.\-/]{2,80}$")
_SPLIT = re.compile(r"[_\-./\s]+|(?<=[a-z])(?=[A-Z])")

WRITE_WORDS = frozenset(
    """send post create add insert update edit modify patch put set delete remove trash destroy archive
    move rename submit upload reply forward react invite share publish schedule cancel accept decline
    complete assign write append replace clear mark star label unsubscribe enable disable
    manage connect disconnect initiate authorize pay transfer purchase buy book register""".split()
)
READ_WORDS = frozenset(
    """get list fetch search find read query retrieve view show describe lookup count check download
    export info details status history recent unread search_messages whoami me""".split()
)


def expand_env(value: Any, missing: set[str]) -> Any:
    if isinstance(value, str):
        def sub(m: re.Match[str]) -> str:
            v = os.environ.get(m.group(1), "")
            if not v:
                missing.add(m.group(1))
            return v
        return _ENV_REF.sub(sub, value)
    if isinstance(value, dict):
        return {k: expand_env(v, missing) for k, v in value.items()}
    if isinstance(value, list):
        return [expand_env(v, missing) for v in value]
    return value


COMPOSIO_API = "https://backend.composio.dev/api/v3"


def http_json(method: str, url: str, headers: dict[str, str], body: Any = None, timeout: float = 30) -> Any:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Content-Type": "application/json", "Accept": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8") or "null")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:300]
        raise MCPError(f"Composio returned {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise MCPError(f"can't reach Composio ({exc.reason})") from exc


def composio_user_id(api_key: str, timeout: float = 30) -> str | None:
    """The user id that owns your ACTIVE connected accounts (most common one)."""
    data = http_json("GET", f"{COMPOSIO_API}/connected_accounts?limit=100", {"x-api-key": api_key}, timeout=timeout)
    ids = Counter(
        str(item.get("user_id"))
        for item in (data or {}).get("items") or []
        if item.get("user_id") and str(item.get("status", "ACTIVE")).upper() == "ACTIVE"
    )
    return ids.most_common(1)[0][0] if ids else None


def composio_session(api_key: str, user_id: str, toolkits: list[str], timeout: float = 30,
                     multi_account: bool = True) -> str:
    """Create a Composio Tool Router session and return its MCP URL.

    multi_account lets one app have several connected accounts (e.g. two
    Notion workspaces) instead of only the most recently connected one.
    Options the server rejects are dropped one at a time.
    """
    body: dict[str, Any] = {"user_id": user_id}
    if multi_account:
        body["multi_account"] = {"enable": True, "max_accounts_per_toolkit": 5, "require_explicit_selection": False}
    if toolkits:
        body["toolkits"] = {"enable": toolkits}
    attempts = [body]
    if toolkits:
        attempts.append({k: v for k, v in body.items() if k != "toolkits"})
    if multi_account:
        attempts.append({"user_id": user_id})
    data: Any = None
    for i, attempt in enumerate(attempts):
        try:
            data = http_json("POST", f"{COMPOSIO_API}/tool_router/session", {"x-api-key": api_key}, attempt, timeout)
            break
        except MCPError as exc:
            if i == len(attempts) - 1 or "401" in str(exc) or "403" in str(exc):
                raise
            log(f"composio session options {sorted(attempt)} rejected ({exc}); trying simpler options")
    url = ((data or {}).get("mcp") or {}).get("url")
    if not url:
        raise MCPError("Composio didn't return an MCP URL for the session")
    return str(url)


def words(text: str) -> list[str]:
    return [w.lower() for w in _SPLIT.split(text) if w]


# Tools that run something else; what they run decides read vs write.
EXECUTOR_WORDS = frozenset("execute exec run invoke bash shell workbench sandbox multi".split())
# Argument keys that say what THIS call does ("action": "list").
_ACTION_KEYS = frozenset("action operation op method mode".split())
# Argument keys that name a tool for an executor to run ("tool_slug": "GMAIL_SEND_EMAIL").
_TOOL_REF_KEYS = frozenset("tool_slug tool_slugs slug slugs tool_name tool_names function_name".split())
# Argument keys holding code or shell commands.
_CODE_KEYS = frozenset("command commands code script cmd python".split())
# Slugs written inside code, like GMAIL_SEND_EMAIL.
_SLUG = re.compile(r"\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+){1,}\b")
# Code that reaches outside the sandbox (could send your data somewhere) counts as a write.
_NETWORK = re.compile(
    r"\b(curl|wget|ncat|nc|ssh|scp|sftp|ftp|telnet|requests|urllib|httpx|aiohttp|socket|smtplib|fetch)\b|https?://",
    re.IGNORECASE,
)


def _values_under(args: Any, keys: frozenset[str], out: list[str]) -> list[str]:
    """Collect string values (recursively) stored under any of the given keys."""
    if isinstance(args, dict):
        for k, v in args.items():
            if str(k).lower() in keys:
                _strings(v, out)
            else:
                _values_under(v, keys, out)
    elif isinstance(args, list):
        for x in args[:100]:
            _values_under(x, keys, out)
    return out


def _strings(v: Any, out: list[str]) -> None:
    if isinstance(v, str):
        out.append(v)
    elif isinstance(v, dict):
        for x in v.values():
            _strings(x, out)
    elif isinstance(v, list):
        for x in v[:100]:
            _strings(x, out)


def _verbs(texts: list[str]) -> tuple[bool, bool]:
    ws = [w for t in texts for w in words(t)]
    return any(w in WRITE_WORDS for w in ws), any(w in READ_WORDS for w in ws)


def classify(tool_name: str, args: dict[str, Any], annotations: dict[str, Any] | None = None,
             read_tools: list[str] | None = None) -> str:
    """'read' or 'write' for one specific call. Only writes ask for permission.

    Looks only where the meaning is, never at free text or account nicknames
    (Composio names accounts like "gmail_cobia-put"):
      1. an "action"/"operation" argument says what this call does;
      2. for ordinary tools, the tool's own name ("list_assignments", "send_message");
      3. for executor tools (execute, run, bash, workbench), what they execute:
         the tool slugs they're given and the code they run. Code that can
         reach the internet counts as a write, since it could send data out.
    Anything still unclear counts as a write.
    """
    args = args or {}
    name_w = words(tool_name)
    executor = any(w in EXECUTOR_WORDS for w in name_w)

    act_write, act_read = _verbs(_values_under(args, _ACTION_KEYS, []))
    if act_write:
        return "write"
    if act_read and not executor:
        return "read"

    if not executor:
        name_write, name_read = _verbs([tool_name])
        if name_write:
            return "write"
        if (annotations or {}).get("readOnlyHint") is True or name_read:
            return "read"
        if read_tools and any(fnmatch(tool_name, p) for p in read_tools):
            return "read"
        return "write"

    refs = _values_under(args, _TOOL_REF_KEYS, [])
    code = _values_under(args, _CODE_KEYS, [])
    refs += [m for c in code for m in _SLUG.findall(c)]
    ref_write, ref_read = _verbs(refs)
    if ref_write:
        return "write"
    if any(_NETWORK.search(c) for c in code):
        return "write"
    if ref_read or code or act_read:
        return "read"
    return "write"


def approval_key(tool_name: str, args: dict[str, Any]) -> str | None:
    """What an "Always allow" for this call should cover, or None if it can't be remembered.

    Ordinary tools: the tool's own name ("send_message"), plus the action
    argument when there is one ("manage_event#create"). Executor tools: the
    exact tool slugs they run ("GMAIL_SEND_EMAIL"), never the executor
    itself, so allowing one Gmail send doesn't allow everything it can run.
    Code, unknown targets, and anything that deletes or moves money can't be
    remembered and always asks.
    """
    from .permissions import NEVER_REMEMBER

    args = args or {}
    name_w = words(tool_name)
    executor = any(w in EXECUTOR_WORDS for w in name_w)
    if executor:
        if _values_under(args, _CODE_KEYS, []):
            return None
        refs = sorted({r for r in _values_under(args, _TOOL_REF_KEYS, []) if _IDENT.match(r)})
        if not refs:
            return None
        key = "+".join(refs)
    else:
        actions = sorted({a.lower() for a in _values_under(args, _ACTION_KEYS, []) if a})
        key = f"{tool_name}#{'+'.join(actions)}" if actions else tool_name
    if any(w in NEVER_REMEMBER for w in words(key.replace("#", " ").replace("+", " "))):
        return None
    return key


@dataclass
class Connection:
    name: str
    url: str
    headers: dict[str, str] = field(default_factory=dict)
    description: str = ""
    writes: str = "confirm"
    include: list[str] = field(default_factory=lambda: ["*"])
    exclude: list[str] = field(default_factory=list)
    read_tools: list[str] = field(default_factory=list)  # tool names you know only read
    missing_env: set[str] = field(default_factory=set)
    server: MCPServer | None = None
    # Composio Tool Router: Little Guy creates the session (and its URL) himself.
    composio_key: str = ""
    composio_user: str = ""
    toolkits: list[str] = field(default_factory=list)
    multi_account: bool = True
    timeout: float = 30

    def wants(self, tool: str) -> bool:
        return any(fnmatch(tool, p) for p in self.include) and not any(fnmatch(tool, p) for p in self.exclude)


@dataclass
class RemoteTool:
    qualified: str  # name shown to the model, e.g. brightspace__get_assignments
    connection: Connection
    name: str
    description: str
    schema: dict[str, Any]
    annotations: dict[str, Any]


def qualify(conn: str, tool: str) -> str:
    name = re.sub(r"[^A-Za-z0-9_-]", "_", f"{conn}__{tool}")
    return name[:64]


class ConnectionManager:
    def __init__(self, cache_seconds: float = 300) -> None:
        self.path: Path | None = None
        self._mtime = 0.0
        self.connections: list[Connection] = []
        self.problems: dict[str, str] = {}
        self._tools: list[RemoteTool] = []
        self._tools_at = 0.0
        self.cache_seconds = cache_seconds
        self._lock = threading.Lock()

    # ----- config ---------------------------------------------------------------
    def set_path(self, path: str | None) -> None:
        self.path = Path(path) if path else None
        self._mtime = 0.0
        self.reload_if_changed()

    def reload_if_changed(self) -> None:
        if not self.path or not self.path.is_file():
            if self.connections:
                self.connections, self._tools = [], []
            return
        mtime = self.path.stat().st_mtime
        if mtime == self._mtime:
            return
        self._mtime = mtime
        try:
            data = jsonc.load(self.path)
        except Exception as exc:  # noqa: BLE001
            self.problems = {"connections.jsonc": str(exc)}
            log("connections.jsonc:", exc)
            return
        self.load_dict(data)

    def load_dict(self, data: dict[str, Any]) -> None:
        conns: list[Connection] = []
        problems: dict[str, str] = {}
        for name, raw in (data.get("servers") or {}).items():
            if not isinstance(raw, dict) or raw.get("enabled") is False:
                continue
            missing: set[str] = set()
            spec = expand_env(raw, missing)
            if spec.get("type") == "composio":
                if not spec.get("apiKey"):
                    problems[name] = f"set {', '.join(sorted(missing)) or 'COMPOSIO_API_KEY'} in agent/.env"
                    continue
                conns.append(Connection(
                    name=name, url="", description=str(spec.get("description") or ""),
                    writes=str(spec.get("writes") or "confirm"),
                    include=list(spec.get("include") or ["*"]), exclude=list(spec.get("exclude") or []),
                    read_tools=list(spec.get("readTools") or []),
                    composio_key=str(spec["apiKey"]), composio_user=str(spec.get("userId") or ""),
                    toolkits=[str(t) for t in spec.get("toolkits") or []],
                    multi_account=spec.get("multiAccount", True) is not False,
                    timeout=float(spec.get("timeoutSeconds") or 60),
                ))
                continue
            url = str(spec.get("url") or "")
            if missing or not url:
                problems[name] = f"set {', '.join(sorted(missing)) or 'url'} in agent/.env"
                continue
            c = Connection(
                name=name,
                url=url,
                headers={k: str(v) for k, v in (spec.get("headers") or {}).items()},
                description=str(spec.get("description") or ""),
                writes=str(spec.get("writes") or "confirm"),
                include=list(spec.get("include") or ["*"]),
                exclude=list(spec.get("exclude") or []),
                read_tools=list(spec.get("readTools") or []),
            )
            c.server = MCPServer(name, url, c.headers, timeout=float(spec.get("timeoutSeconds") or 30))
            conns.append(c)
        with self._lock:
            self.connections = conns
            self.problems = problems
            self._tools = []
            self._tools_at = 0.0
        log(f"connections: {[c.name for c in conns]} problems={problems}")

    # ----- tools ----------------------------------------------------------------
    def tools(self, refresh: bool = False) -> list[RemoteTool]:
        self.reload_if_changed()
        with self._lock:
            fresh = time.time() - self._tools_at < self.cache_seconds
            if self._tools and fresh and not refresh:
                return list(self._tools)
            conns = list(self.connections)
        out: list[RemoteTool] = []
        problems = {k: v for k, v in self.problems.items() if k not in {c.name for c in conns}}
        for c in conns:
            try:
                if c.server is None and c.composio_key:
                    self._open_composio(c)
                assert c.server is not None
                for t in c.server.list_tools():
                    if not c.wants(t.get("name", "")):
                        continue
                    out.append(RemoteTool(qualify(c.name, t["name"]), c, t["name"], t.get("description") or "",
                                          t.get("inputSchema") or {"type": "object", "properties": {}},
                                          t.get("annotations") or {}))
            except (MCPError, OSError, ValueError) as exc:
                problems[c.name] = str(exc)
                log(f"connection {c.name} failed: {exc}")
                if c.composio_key:
                    c.server = None  # make a fresh session next time
        with self._lock:
            self._tools, self._tools_at, self.problems = out, time.time(), problems
        return out

    def _open_composio(self, c: Connection) -> None:
        user = c.composio_user or composio_user_id(c.composio_key, c.timeout) or "default"
        url = composio_session(c.composio_key, user, c.toolkits, c.timeout, c.multi_account)
        c.composio_user, c.url = user, url
        c.server = MCPServer(c.name, url, {"x-api-key": c.composio_key}, timeout=c.timeout)
        log(f"composio: session for user {user!r} ready")

    def find(self, qualified: str) -> RemoteTool | None:
        for t in self._tools:
            if t.qualified == qualified:
                return t
        return None

    def call(self, tool: RemoteTool, args: dict[str, Any]) -> tuple[str, bool]:
        c = tool.connection
        if c.server is None and c.composio_key:
            self._open_composio(c)
        assert c.server is not None
        try:
            return c.server.call_tool(tool.name, args)
        except MCPError as exc:
            if not c.composio_key:
                raise
            # Composio sessions can expire; open a fresh one and try once more.
            log(f"{c.name}: call failed ({exc}); reopening the Composio session")
            self._open_composio(c)
            assert c.server is not None
            return c.server.call_tool(tool.name, args)

    def status(self) -> list[dict[str, Any]]:
        tools = self.tools(refresh=True)
        out = []
        for c in self.connections:
            n = sum(1 for t in tools if t.connection is c)
            row = {"name": c.name, "ok": c.name not in self.problems, "tools": n,
                   "writes": c.writes, "problem": self.problems.get(c.name)}
            if c.composio_key:
                row["user"] = c.composio_user
            out.append(row)
        for name, problem in self.problems.items():
            if not any(c.name == name for c in self.connections):
                out.append({"name": name, "ok": False, "tools": 0, "problem": problem})
        return out
