"""Pack a folder of PNG frames into one spritesheet and print the pet.json entry.

Useful when you export frames from Aseprite, Procreate, After Effects or
Figma. Separate frame files work fine too; a sheet is just tidier for
animations with many frames.

    python tools/frames_to_sheet.py exports/walk  customize/pets/dino/walk.png --fps 12
    python tools/frames_to_sheet.py exports/walk  out.png --columns 4

Frames are sorted by file name (walk_01.png, walk_02.png, ...).
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("frames_dir")
    ap.add_argument("output")
    ap.add_argument("--columns", type=int, default=0, help="default: all frames in one row (max 8)")
    ap.add_argument("--fps", type=float, default=10)
    args = ap.parse_args()

    try:
        from PIL import Image
    except ImportError:
        sys.exit("Needs Pillow: pip install Pillow (it's already in agent/requirements.txt)")

    files = sorted(p for p in Path(args.frames_dir).iterdir() if p.suffix.lower() in {".png", ".webp"})
    if not files:
        sys.exit("No .png or .webp frames found")
    frames = [Image.open(f).convert("RGBA") for f in files]
    w = max(f.width for f in frames)
    h = max(f.height for f in frames)
    cols = args.columns or min(len(frames), 8)
    rows = math.ceil(len(frames) / cols)

    sheet = Image.new("RGBA", (cols * w, rows * h), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        # Bottom-centre each frame so feet stay on the same line.
        x = (i % cols) * w + (w - f.width) // 2
        y = (i // cols) * h + (h - f.height)
        sheet.paste(f, (x, y))
    out = Path(args.output)
    sheet.save(out)

    entry = {
        "sheet": {"file": out.name, "frameWidth": w, "frameHeight": h, "count": len(frames), "columns": cols},
        "fps": args.fps,
    }
    print(f"Saved {out} ({len(frames)} frames, {cols}x{rows} grid of {w}x{h})")
    print("Paste into pet.json under \"animations\":")
    print(f'  "walk": {json.dumps(entry)}')


if __name__ == "__main__":
    main()
