"""Saved "Always allow" decisions, in customize/permissions.jsonc.

When Little Guy wants to do a write (send, create...) and you press
"Always allow", the decision is saved here for that ONE action on that ONE
connection, e.g. iMessage > send_message. Next time it runs without asking.

    {
      "iMessage": {
        "send_message": { "allowed": true, "since": "2026-12-01" }
      },
      "Notion": {
        "NOTION_CREATE_PAGE": { "allowed": false, "approvals": 2 }
      }
    }

"approvals" counts plain Allow clicks; after two, the approval bubble
suggests Always allow. Delete a line (or the whole file) to be asked again;
hand edits apply on the next question. A connection's "writes": "block" in
connections.jsonc always wins over anything saved here.
"""
from __future__ import annotations

import json
import os
import threading
from datetime import date
from pathlib import Path
from typing import Any

from . import jsonc
from .protocol import log

# Actions that never get "Always allow": they destroy something or move money.
NEVER_REMEMBER = frozenset(
    """delete remove trash destroy archive revoke clear unsubscribe disconnect
    pay transfer purchase buy""".split()
)

HEADER = (
    "// Little Guy: actions you chose \"Always allow\" for. Delete an entry (or this file)\n"
    "// to be asked again. Right-click > Connections > Manage permissions does the same.\n"
)


class PermissionStore:
    def __init__(self, path: str | Path | None = None) -> None:
        self.path: Path | None = Path(path) if path else None
        self._data: dict[str, dict[str, dict[str, Any]]] = {}
        self._stamp: float | None = None
        self._lock = threading.Lock()

    def set_path(self, path: str | Path | None) -> None:
        with self._lock:
            new = Path(path) if path else None
            if new != self.path:
                self.path, self._stamp, self._data = new, None, {}

    # ----- reading ----------------------------------------------------------------
    def _refresh(self) -> None:
        """Re-read the file if it changed on disk (hand edits apply right away)."""
        if not self.path:
            return
        try:
            stamp = self.path.stat().st_mtime
        except OSError:
            self._data, self._stamp = {}, None
            return
        if stamp == self._stamp:
            return
        self._stamp = stamp
        try:
            raw = jsonc.load(self.path)
        except Exception as exc:  # noqa: BLE001
            log(f"permissions.jsonc can't be read ({exc}); asking for everything until it's fixed")
            self._data = {}
            return
        data: dict[str, dict[str, dict[str, Any]]] = {}
        if isinstance(raw, dict):
            for conn, tools in raw.items():
                if isinstance(tools, dict):
                    data[str(conn)] = {str(k): v for k, v in tools.items() if isinstance(v, dict)}
        self._data = data

    def _entry(self, connection: str, key: str) -> dict[str, Any]:
        return self._data.get(connection, {}).get(key, {})

    def is_allowed(self, connection: str, key: str) -> bool:
        with self._lock:
            self._refresh()
            return self._entry(connection, key).get("allowed") is True

    def approvals(self, connection: str, key: str) -> int:
        with self._lock:
            self._refresh()
            n = self._entry(connection, key).get("approvals", 0)
            return n if isinstance(n, int) else 0

    def list(self) -> list[dict[str, Any]]:
        """Every saved "Always allow", for the Manage permissions menu."""
        with self._lock:
            self._refresh()
            return [
                {"connection": conn, "action": key, "since": entry.get("since")}
                for conn, tools in sorted(self._data.items())
                for key, entry in sorted(tools.items())
                if entry.get("allowed") is True
            ]

    # ----- writing ----------------------------------------------------------------
    def allow(self, connection: str, key: str) -> None:
        self._update(connection, key, lambda e: {**e, "allowed": True, "since": date.today().isoformat()})
        log(f"always allow saved: {connection} > {key}")

    def revoke(self, connection: str, key: str) -> bool:
        with self._lock:
            self._refresh()
            found = self._entry(connection, key).get("allowed") is True
        if found:
            self._update(connection, key, lambda e: {k: v for k, v in e.items() if k not in ("allowed", "since")})
            log(f"always allow removed: {connection} > {key}")
        return found

    def count_approval(self, connection: str, key: str) -> int:
        """One more plain Allow click. Returns the new count."""
        result = {"n": 0}

        def bump(e: dict[str, Any]) -> dict[str, Any]:
            n = e.get("approvals", 0)
            result["n"] = (n if isinstance(n, int) else 0) + 1
            return {**e, "approvals": result["n"]}

        self._update(connection, key, bump)
        return result["n"]

    def _update(self, connection: str, key: str, change: Any) -> None:
        with self._lock:
            if not self.path:
                return
            self._refresh()
            tools = self._data.setdefault(connection, {})
            entry = change(dict(tools.get(key, {})))
            if entry:
                tools[key] = entry
            else:
                tools.pop(key, None)
            if not tools:
                self._data.pop(connection, None)
            self._write()

    def _write(self) -> None:
        assert self.path is not None
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(self.path.name + ".tmp")
        tmp.write_text(HEADER + json.dumps(self._data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        os.replace(tmp, self.path)  # atomic: a crash never leaves half a file
        self._stamp = self.path.stat().st_mtime
