"""Talk to Little Guy's brain from a terminal, without Electron.

Examples (run from the agent folder with the venv active):
    python cli.py "where is the new folder button"   # 3 s to click into your app
    python cli.py --elements                          # list what accessibility sees
    python cli.py --tutorial explorer-new-folder      # print each step's target
    python cli.py --wait 0 "sort"                     # no countdown
Add --mock to use the fake screen (works on any OS).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

from lgagent import dpi

DPI_MODE = dpi.make_dpi_aware()

from lgagent import matching  # noqa: E402
from lgagent.app import build_server  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("question", nargs="?", help="what to look for")
    parser.add_argument("--wait", type=float, default=3.0, help="seconds to switch to your app first")
    parser.add_argument("--elements", action="store_true", help="list the elements accessibility exposes")
    parser.add_argument("--tutorial", help="walk through a tutorial id and print every step")
    parser.add_argument("--mock", action="store_true", help="use the fake screen")
    parser.add_argument("--top", type=int, default=8, help="how many ranked matches to show")
    args = parser.parse_args()

    if args.mock:
        os.environ["LITTLE_GUY_ADAPTER"] = "mock"

    events: list[dict] = []
    server = build_server(dpi_mode=DPI_MODE, send=events.append)
    agent = server.agent  # type: ignore[attr-defined]
    agent.configure({"settings": {"tutorialsDir": str(ROOT / "customize" / "tutorials")}})
    print(f"adapter={agent.adapter.name} dpi={DPI_MODE} ai={agent.ai.describe()}")

    if args.wait > 0 and not args.mock:
        print(f"Switch to your app... ({args.wait:.0f}s)")
        time.sleep(args.wait)

    def run(rtype: str, **payload) -> dict:
        rid = f"cli-{len(events)}"
        events.clear()
        server.handle_line(json.dumps({"id": rid, "type": rtype, **payload}))
        deadline = time.time() + 60
        while time.time() < deadline:
            if any(e.get("type") in ("result", "error", "cancelled") for e in events):
                break
            time.sleep(0.02)
        for e in events:
            if e.get("type") == "status":
                print(f"  ...{e['state']}")
        return next((e for e in events if e.get("type") in ("result", "error", "cancelled")), {})

    if args.elements:
        res = run("debug.elements")
        if res.get("type") == "error":
            print("error:", res.get("message"))
        else:
            print(f"Window: {res['window']}")
            print(f"{res['count']} elements in {res['elapsedMs']} ms")
            for e in res["elements"]:
                b = e["bounds"]
                print(f"  {e['role']:<22} {e['name'][:50]:<50} ({b['x']},{b['y']}) {b['width']}x{b['height']}")
    elif args.tutorial:
        res = run("tutorial.start", tutorial=args.tutorial)
        while True:
            print(json.dumps(res, indent=2))
            if res.get("type") != "result" or res.get("tutorial", {}).get("finished"):
                break
            res = run("tutorial.next")
    elif args.question:
        snap = agent.adapter.snapshot()
        query = matching.parse_query(args.question)
        print(f"Window: {snap.window.title if snap.window else None!r}  ({len(snap.elements)} elements)")
        print(f"Key phrase: {query.phrase!r}  role hints: {sorted(query.role_hints) or '-'}")
        for c in matching.rank(query, snap.elements, limit=args.top):
            print(f"  {c.score:.2f}  {c.element.role:<22} {c.element.name[:60]}")
        print("\nAgent reply:")
        print(json.dumps(run("ask", text=args.question), indent=2))
    else:
        parser.print_help()

    server.shutdown()
    agent.adapter.stop()
    sys.exit(0)


if __name__ == "__main__":
    main()
