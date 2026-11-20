"""Little Guy agent entrypoint.

Electron starts this file as a child process and talks to it with one JSON
object per line: requests arrive on stdin, events go out on stdout.

Rules that keep the protocol healthy:
  * stdout carries protocol messages only. `print()` is redirected to stderr
    automatically, so stray debug prints can't corrupt the stream.
  * Every request with an "id" gets exactly one terminal reply:
    "result", "error" or "cancelled". "status" events may come before it.

Run `python cli.py` instead if you want to poke at the agent from a terminal.
"""
from __future__ import annotations

import sys

# DPI awareness must be set before any UI Automation library is imported.
from lgagent import dpi

DPI_MODE = dpi.make_dpi_aware()

from lgagent import protocol  # noqa: E402
from lgagent.app import build_server  # noqa: E402


def main() -> None:
    protocol.claim_stdout()
    server = build_server(dpi_mode=DPI_MODE)
    server.announce_ready()
    try:
        for line in sys.stdin:
            line = line.strip()
            if line:
                server.handle_line(line)
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
