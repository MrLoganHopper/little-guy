"""Generates the default Little Guy art (SVG frames) into customize/pets/little-guy/.

You don't need this to customize Little Guy; just drop your own images into a
pet folder (see docs/CUSTOMIZING.md). It's here so the default character can
be tweaked by changing a few numbers and colors and re-running:

    python tools/make_default_pet.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "customize" / "pets" / "little-guy"

# ---- palette: change these to recolor the default pet -----------------------
BODY = "#FFB547"
BELLY = "#FFDC93"
LINE = "#4A3222"
CHEEK = "#FF8FA3"
EYE = "#FFFFFF"
PUPIL = "#2B1D12"
LEAF = "#6CC46A"
ACCENT = "#FF8A3D"
STROKE = 4

CX, CY, RX, RY = 64, 76, 37, 34  # body ellipse


def svg(*parts: str) -> str:
    body = "\n  ".join(p for p in parts if p)
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">\n'
        f'  <g stroke="{LINE}" stroke-width="{STROKE}" stroke-linecap="round" stroke-linejoin="round">\n'
        f"  {body}\n"
        "  </g>\n</svg>\n"
    )


def feet(dl=(0, 0), dr=(0, 0)) -> str:
    (lx, ly), (rx, ry) = dl, dr
    return (
        f'<ellipse cx="{50 + lx}" cy="{109 + ly}" rx="10" ry="6.5" fill="{BODY}"/>'
        f'<ellipse cx="{78 + rx}" cy="{109 + ry}" rx="10" ry="6.5" fill="{BODY}"/>'
    )


def body(dy=0, sx=1.0, sy=1.0) -> str:
    rx, ry = RX * sx, RY * sy
    cy = CY + dy + (RY - ry)
    top = cy - ry
    stem = f'<path d="M64 {top + 2} q-1 -9 3 -14" fill="none"/>'
    leaf = (
        f'<path d="M66 {top - 11} q10 -10 20 -3 q-8 10 -20 3 z" fill="{LEAF}"/>'
    )
    return (
        stem
        + leaf
        + f'<ellipse cx="{CX}" cy="{cy}" rx="{rx}" ry="{ry}" fill="{BODY}"/>'
        + f'<ellipse cx="{CX}" cy="{cy + ry * 0.38}" rx="{rx * 0.58}" ry="{ry * 0.46}" fill="{BELLY}" stroke="none"/>'
    )


def cheeks(dy=0) -> str:
    return (
        f'<ellipse cx="40" cy="{86 + dy}" rx="6" ry="3.6" fill="{CHEEK}" stroke="none" opacity=".75"/>'
        f'<ellipse cx="88" cy="{86 + dy}" rx="6" ry="3.6" fill="{CHEEK}" stroke="none" opacity=".75"/>'
    )


def eyes(kind="open", look=(0, 0), dy=0) -> str:
    lx, rx_, y = 50, 78, 70 + dy
    px, py = look
    if kind == "open":
        out = ""
        for x in (lx, rx_):
            out += f'<ellipse cx="{x}" cy="{y}" rx="8.5" ry="10.5" fill="{EYE}" stroke-width="3"/>'
            out += f'<circle cx="{x + px}" cy="{y + 1 + py}" r="5" fill="{PUPIL}" stroke="none"/>'
            out += f'<circle cx="{x + px + 1.8}" cy="{y - 1.5 + py}" r="1.7" fill="#fff" stroke="none"/>'
        return out
    if kind == "blink":
        return "".join(f'<path d="M{x - 8} {y + 1} q8 4 16 0" fill="none"/>' for x in (lx, rx_))
    if kind == "happy":
        return "".join(f'<path d="M{x - 7} {y + 3} q7 -10 14 0" fill="none"/>' for x in (lx, rx_))
    if kind == "closed":
        return "".join(f'<path d="M{x - 7} {y + 2} q7 6 14 0" fill="none"/>' for x in (lx, rx_))
    if kind == "wide":
        out = ""
        for x in (lx, rx_):
            out += f'<ellipse cx="{x}" cy="{y}" rx="9.5" ry="11.5" fill="{EYE}" stroke-width="3"/>'
            out += f'<circle cx="{x}" cy="{y}" r="3.2" fill="{PUPIL}" stroke="none"/>'
        return out
    if kind == "confused":
        return (
            f'<ellipse cx="{lx}" cy="{y}" rx="8.5" ry="10.5" fill="{EYE}" stroke-width="3"/>'
            f'<circle cx="{lx + 2}" cy="{y + 1}" r="5" fill="{PUPIL}" stroke="none"/>'
            f'<ellipse cx="{rx_}" cy="{y + 1}" rx="7" ry="8" fill="{EYE}" stroke-width="3"/>'
            f'<circle cx="{rx_ - 1}" cy="{y + 2}" r="4" fill="{PUPIL}" stroke="none"/>'
            f'<path d="M{lx - 9} {y - 16} l12 3" fill="none" stroke-width="3"/>'
        )
    raise ValueError(kind)


def mouth(kind="smile", dy=0) -> str:
    y = 89 + dy
    if kind == "smile":
        return f'<path d="M57 {y} q7 6 14 0" fill="none" stroke-width="3.2"/>'
    if kind == "open":
        return f'<path d="M56 {y - 1} q8 12 16 0 z" fill="#B23A48" stroke-width="3"/>'
    if kind == "big":
        return f'<path d="M53 {y - 2} q11 16 22 0 z" fill="#B23A48" stroke-width="3"/>'
    if kind == "o":
        return f'<ellipse cx="64" cy="{y + 2}" rx="4" ry="5" fill="#B23A48" stroke-width="3"/>'
    if kind == "flat":
        return f'<path d="M58 {y + 1} h12" fill="none" stroke-width="3.2"/>'
    if kind == "wobble":
        return f'<path d="M56 {y + 2} q4 -4 8 0 t8 0" fill="none" stroke-width="3.2"/>'
    raise ValueError(kind)


def arm(x, y, angle, length=14) -> str:
    """A stubby arm from (x, y) at angle degrees (0 = right, -90 = up)."""
    rad = math.radians(angle)
    ex, ey = x + length * math.cos(rad), y + length * math.sin(rad)
    return (
        f'<path d="M{x:.1f} {y:.1f} L{ex:.1f} {ey:.1f}" stroke="{LINE}" stroke-width="13" fill="none"/>'
        f'<path d="M{x:.1f} {y:.1f} L{ex:.1f} {ey:.1f}" stroke="{BODY}" stroke-width="6.5" fill="none"/>'
    )


def arms(left=150, right=30, dy=0) -> str:
    return arm(30, 84 + dy, left) + arm(98, 84 + dy, right)


def pointing_arm(wiggle=0) -> str:
    # Shoulder at the right side of the body, fingertip near (121, 24).
    sx, sy = 95, 70
    ex, ey = 113 + wiggle, 34 - wiggle
    return (
        f'<path d="M{sx} {sy} L{ex} {ey}" stroke="{LINE}" stroke-width="13" fill="none"/>'
        f'<path d="M{sx} {sy} L{ex} {ey}" stroke="{BODY}" stroke-width="6.5" fill="none"/>'
        f'<circle cx="{ex + 1}" cy="{ey - 1}" r="6.5" fill="{BODY}" stroke-width="3.5"/>'
        f'<path d="M{ex + 3} {ey - 5} L{ex + 8} {ey - 10}" stroke="{LINE}" stroke-width="8" fill="none"/>'
        f'<path d="M{ex + 3} {ey - 5} L{ex + 8} {ey - 10}" stroke="{BODY}" stroke-width="3" fill="none"/>'
    )


def think_dots(n: int) -> str:
    dots = [(98, 30, 3.5), (108, 20, 4.5), (120, 9, 5.5)]
    return "".join(
        f'<circle cx="{x}" cy="{y}" r="{r}" fill="{ACCENT}" stroke="none"/>' for x, y, r in dots[:n]
    )


def text(t: str, x: float, y: float, size: int, rotate: float = 0) -> str:
    return (
        f'<text x="{x}" y="{y}" font-family="Arial Rounded MT Bold, Arial, sans-serif" font-weight="700" '
        f'font-size="{size}" fill="{ACCENT}" stroke="none" transform="rotate({rotate} {x} {y})">{t}</text>'
    )


def sweat() -> str:
    return '<path d="M100 44 q5 8 0 11 q-5 -3 0 -11 z" fill="#8FD3FF" stroke-width="2.5"/>'


FRAMES: dict[str, str] = {
    "idle-1": svg(feet(), arms(), body(), cheeks(), eyes(), mouth()),
    "idle-blink": svg(feet(), arms(), body(), cheeks(), eyes("blink"), mouth()),
    "idle-look": svg(feet(), arms(), body(), cheeks(), eyes(look=(-3, 0)), mouth()),
    "walk-1": svg(feet((-4, 0), (4, -4)), arms(160, 40), body(), cheeks(), eyes(look=(2, 0)), mouth()),
    "walk-2": svg(feet((0, -2), (0, 0)), arms(150, 30, -3), body(-3), cheeks(-3), eyes(look=(2, 0), dy=-3), mouth(dy=-3)),
    "walk-3": svg(feet((4, -4), (-4, 0)), arms(140, 20), body(), cheeks(), eyes(look=(2, 0)), mouth()),
    "walk-4": svg(feet((0, 0), (0, -2)), arms(150, 30, -3), body(-3), cheeks(-3), eyes(look=(2, 0), dy=-3), mouth(dy=-3)),
    "point-1": svg(feet(), arm(30, 84, 150), body(), pointing_arm(), cheeks(), eyes(look=(3, -3)), mouth("open")),
    "point-2": svg(feet(), arm(30, 84, 140), body(), pointing_arm(1), cheeks(), eyes(look=(3, -3)), mouth("smile")),
    "think-1": svg(feet(), arms(150, 60), body(), cheeks(), eyes(look=(2, -4)), mouth("flat"), think_dots(1)),
    "think-2": svg(feet(), arms(150, 60), body(), cheeks(), eyes(look=(2, -4)), mouth("flat"), think_dots(2)),
    "think-3": svg(feet(), arms(150, 60), body(), cheeks(), eyes(look=(2, -4)), mouth("flat"), think_dots(3)),
    "talk-1": svg(feet(), arms(), body(), cheeks(), eyes(), mouth("open")),
    "talk-2": svg(feet(), arms(), body(), cheeks(), eyes(), mouth("smile")),
    "happy-1": svg(feet(), arms(-130, -50, -4), body(-4, 1.0, 1.0), cheeks(-4), eyes("happy", dy=-4), mouth("big", dy=-4)),
    "happy-2": svg(feet(), arms(-150, -30), body(2, 1.04, 0.95), cheeks(2), eyes("happy", dy=2), mouth("big", dy=2)),
    "confused-1": svg(feet(), arms(150, -70), body(), cheeks(), eyes("confused"), mouth("wobble"), text("?", 100, 34, 30, 12)),
    "confused-2": svg(feet(), arms(150, -60), body(), cheeks(), eyes("confused"), mouth("wobble"), text("?", 102, 30, 30, -8)),
    "drag-1": svg(feet((-4, 6), (4, 6)), arms(-120, -60), body(), cheeks(), eyes("wide"), mouth("o"), sweat()),
    "drag-2": svg(feet((-6, 8), (6, 4)), arms(-110, -70), body(), cheeks(), eyes("wide"), mouth("o"), sweat()),
    "sleep-1": svg(feet(), arms(), body(1, 1.03, 0.97), cheeks(1), eyes("closed", dy=1), mouth("smile", dy=1), text("z", 98, 40, 18)),
    "sleep-2": svg(feet(), arms(), body(0), cheeks(), eyes("closed"), mouth("o"), text("z", 98, 40, 18), text("Z", 108, 22, 24)),
    "wave-1": svg(feet(), arm(30, 84, 150), arm(98, 76, -70, 18), body(), cheeks(), eyes("happy"), mouth("open")),
    "wave-2": svg(feet(), arm(30, 84, 150), arm(98, 76, -40, 18), body(), cheeks(), eyes("happy"), mouth("big")),
}

MANIFEST = {
    "$comment": "See docs/CUSTOMIZING.md. Paths are relative to this folder. Save and Little Guy reloads.",
    "name": "Little Guy",
    "size": {"width": 96, "height": 96},
    "pointer": {"x": 0.945, "y": 0.18},
    "pixelArt": False,
    "flipForLeft": True,
    "animations": {
        "idle": {
            "frames": [
                {"file": "idle-1.svg", "ms": 2400},
                {"file": "idle-blink.svg", "ms": 130},
                {"file": "idle-1.svg", "ms": 1700},
                {"file": "idle-look.svg", "ms": 900},
            ]
        },
        "walk": {"frames": ["walk-1.svg", "walk-2.svg", "walk-3.svg", "walk-4.svg"], "fps": 10},
        "point": {"frames": ["point-1.svg", "point-2.svg"], "fps": 2.5, "motion": "bob"},
        "think": {"frames": ["think-1.svg", "think-2.svg", "think-3.svg"], "fps": 3},
        "talk": {"frames": ["talk-1.svg", "talk-2.svg"], "fps": 7},
        "happy": {"frames": ["happy-1.svg", "happy-2.svg"], "fps": 4, "motion": "none"},
        "confused": {"frames": ["confused-1.svg", "confused-2.svg"], "fps": 2},
        "drag": {"frames": ["drag-1.svg", "drag-2.svg"], "fps": 5},
        "sleep": {"frames": ["sleep-1.svg", "sleep-2.svg"], "fps": 0.8},
        "wave": {"frames": ["wave-1.svg", "wave-2.svg", "wave-1.svg", "wave-2.svg"], "fps": 6, "loop": False, "then": "idle"},
    },
}


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, content in FRAMES.items():
        (OUT / f"{name}.svg").write_text(content, encoding="utf-8")
    (OUT / "pet.json").write_text(json.dumps(MANIFEST, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {len(FRAMES)} frames + pet.json to {OUT}")


if __name__ == "__main__":
    main()
