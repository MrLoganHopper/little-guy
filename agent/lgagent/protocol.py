"""stdout/stderr plumbing for the NDJSON protocol.

See docs/PROTOCOL.md for the message reference.
"""
from __future__ import annotations

import json
import sys
import threading
from typing import Any, Callable, TextIO

_lock = threading.Lock()
_out: TextIO = sys.stdout

TERMINAL_TYPES = frozenset({"result", "error", "cancelled"})


def claim_stdout() -> None:
    """Keep a private handle to the real stdout and point print() at stderr."""
    global _out
    _out = sys.stdout
    sys.stdout = sys.stderr
    try:
        sys.stdin.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except (AttributeError, ValueError):
        pass


def send(msg: dict[str, Any]) -> None:
    # ensure_ascii keeps the stream safe regardless of the pipe's code page.
    line = json.dumps(msg, ensure_ascii=True, separators=(",", ":"))
    with _lock:
        _out.write(line + "\n")
        _out.flush()


def log(*parts: Any) -> None:
    print("[agent]", *parts, file=sys.stderr, flush=True)


Sender = Callable[[dict[str, Any]], None]
