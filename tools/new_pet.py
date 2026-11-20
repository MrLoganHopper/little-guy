"""Start a new pet by copying an existing one.

    python tools/new_pet.py dino                 # copies little-guy -> dino
    python tools/new_pet.py robot --from dino

Then set "pet": { "name": "dino" } in customize/settings.jsonc and start
replacing the images in customize/pets/dino/. Little Guy reloads on save.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

PETS = Path(__file__).resolve().parent.parent / "customize" / "pets"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("name", help="folder name for the new pet (lowercase, no spaces)")
    ap.add_argument("--from", dest="source", default="little-guy")
    args = ap.parse_args()

    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", args.name):
        sys.exit("Use lowercase letters, numbers, - or _ (it becomes part of a URL).")
    src, dst = PETS / args.source, PETS / args.name
    if not src.is_dir():
        sys.exit(f"No pet called {args.source!r} in {PETS}")
    if dst.exists():
        sys.exit(f"{dst} already exists")

    shutil.copytree(src, dst)
    manifest = dst / "pet.json"
    data = json.loads(manifest.read_text(encoding="utf-8"))
    data["name"] = args.name.replace("-", " ").title()
    manifest.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"Created {dst}")
    print(f'Next: set "pet": {{ "name": "{args.name}" }} in customize/settings.jsonc')


if __name__ == "__main__":
    main()
