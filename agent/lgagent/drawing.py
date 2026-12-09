"""Turns the AI's drawing plans into something Electron can draw.

Two tools use this (see assistant.py):

  draw_on_screen  circles, arrows, highlights... on real controls. The AI
                  names each control by its visible label (or a spot in the
                  window as fractions); we find them all from ONE snapshot of
                  the app and send physical-pixel rectangles.
  draw_diagram    whiteboard boxes and arrows. The AI only names nodes and
                  edges; the layout happens in Electron (shared/drawing.ts).

Also here: the "circle to ask" focus area, which tells the AI which controls
are inside the part of the screen the user circled.

The output format is documented in docs/PROTOCOL.md and typed in
desktop/src/shared/drawing.ts. Keep all three in sync.
"""
from __future__ import annotations

import base64
import io
from dataclasses import dataclass, field
from typing import Any

from . import matching
from .errors import AgentError
from .locator import Locator
from .platform.base import Element, Rect, Snapshot
from .protocol import log
from .server import RequestContext

MARK_KINDS = ("circle", "box", "underline", "highlight", "arrow", "label", "check", "cross", "number")
INKS = ("accent", "red", "blue", "green", "yellow")
SHAPES = ("box", "ellipse", "diamond", "note")
LAYOUTS = ("flow-right", "flow-down", "grid", "free")
LIMITS = {"beats": 8, "marks": 6, "nodes": 16, "edges": 24, "text": 60, "say": 400, "title": 80}
# At most this many labels may fall back to the (slow) AI search per drawing.
AI_LOOKUPS = 3

_MARK_ITEM = {
    "type": "object",
    "properties": {
        "type": {"type": "string", "enum": list(MARK_KINDS),
                 "description": "circle/box: around a control. underline/highlight: emphasise text. arrow: points "
                                "at it (optionally from another control). label: a short handwritten note beside it. "
                                "check/cross: right or wrong. number: a numbered badge for ordering."},
        "target": {"type": "string", "description": "Exact visible label of the control to mark"},
        "area": {"type": "object", "description": "Instead of target: a spot in the app window as fractions "
                 "0..1 of its width and height", "properties": {
                     "x": {"type": "number"}, "y": {"type": "number"},
                     "w": {"type": "number"}, "h": {"type": "number"}}},
        "from": {"type": "string", "description": "Arrows only: label of the control the arrow starts at"},
        "text": {"type": "string", "description": "Short caption (2-5 words) for label/arrow, or the digit for number"},
        "color": {"type": "string", "enum": list(INKS)},
    },
    "required": ["type"],
}

SCREEN_SCHEMA = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "steps": {
            "type": "array", "minItems": 1, "maxItems": LIMITS["beats"],
            "description": "Beats, in order. Little Guy says each one while drawing its marks.",
            "items": {
                "type": "object",
                "properties": {
                    "say": {"type": "string", "description": "One short sentence for this beat"},
                    "marks": {"type": "array", "maxItems": LIMITS["marks"], "items": _MARK_ITEM},
                },
                "required": ["say", "marks"],
            },
        },
    },
    "required": ["title", "steps"],
}

BOARD_SCHEMA = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "layout": {"type": "string", "enum": list(LAYOUTS),
                   "description": "flow-right (default) or flow-down for processes, grid for groups of things, "
                                  "free to place nodes yourself with x/y fractions"},
        "steps": {
            "type": "array", "minItems": 1, "maxItems": LIMITS["beats"],
            "description": "Beats, in order. Each beat adds its nodes and edges to the board while Little Guy "
                           "says it. Edges may refer to nodes from earlier beats.",
            "items": {
                "type": "object",
                "properties": {
                    "say": {"type": "string", "description": "One short sentence for this beat"},
                    "nodes": {"type": "array", "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "text": {"type": "string", "description": "1-4 words"},
                            "shape": {"type": "string", "enum": list(SHAPES)},
                            "color": {"type": "string", "enum": list(INKS)},
                            "x": {"type": "number"}, "y": {"type": "number"},
                        },
                        "required": ["id", "text"],
                    }},
                    "edges": {"type": "array", "items": {
                        "type": "object",
                        "properties": {
                            "from": {"type": "string"}, "to": {"type": "string"},
                            "label": {"type": "string", "description": "1-3 words"},
                            "color": {"type": "string", "enum": list(INKS)},
                        },
                        "required": ["from", "to"],
                    }},
                },
                "required": ["say"],
            },
        },
    },
    "required": ["title", "steps"],
}


def _text(value: Any, limit: int) -> str:
    return str(value).strip()[:limit] if isinstance(value, (str, int, float)) else ""


def _ink(value: Any) -> str | None:
    return value if value in INKS else None


def _fraction(value: Any, default: float) -> float:
    try:
        return min(max(float(value), 0.0), 1.0)
    except (TypeError, ValueError):
        return default


@dataclass
class ScreenResult:
    drawing: dict[str, Any] | None
    marks: int = 0
    dropped: list[str] = field(default_factory=list)

    def summary(self) -> str:
        if not self.drawing:
            return "None of those controls were found on screen, so nothing was drawn. Explain in words instead."
        text = f"Little Guy drew {self.marks} mark(s) and is narrating them."
        if self.dropped:
            text += f" Not found on screen (skipped): {', '.join(self.dropped)}."
        return text


class ScreenResolver:
    """Finds every control a drawing mentions, using one snapshot."""

    def __init__(self, locator: Locator, snap: Snapshot, ctx: RequestContext, settings: Any) -> None:
        assert snap.window is not None
        self.locator = locator
        self.snap = snap
        self.window = snap.window
        self.ctx = ctx
        self.min_score = float(settings.get("matching", "minScore", default=0.40))
        self.confident = float(settings.get("matching", "confidentScore", default=0.62))
        self.ai_left = AI_LOOKUPS
        self.cache: dict[str, Rect | None] = {}

    def label(self, label: str) -> Rect | None:
        key = matching.normalize(label)
        if not key:
            return None
        if key in self.cache:
            return self.cache[key]
        rect: Rect | None = None
        ranked = matching.rank(matching.parse_query(label), self.snap.elements, limit=1)
        best = ranked[0] if ranked else None
        if best and best.score >= self.confident:
            rect = best.element.rect
        elif self.ai_left > 0 and self.locator.ai.available:
            # A wrong circle is worse than none, so unsure matches get a second opinion.
            self.ai_left -= 1
            try:
                found = self.locator.find(label, self.ctx, snap=self.snap)
                rect = found.rect if found else None
            except AgentError as exc:
                log(f"draw: {label!r} not found ({exc.reason})")
        if rect is None and best and best.score >= self.min_score:
            rect = best.element.rect
        self.cache[key] = rect
        return rect

    def area(self, spec: Any) -> Rect | None:
        if not isinstance(spec, dict):
            return None
        w = self.window.rect
        fx, fy = _fraction(spec.get("x"), 0.5), _fraction(spec.get("y"), 0.5)
        fw, fh = _fraction(spec.get("w"), 0.0), _fraction(spec.get("h"), 0.0)
        width, height = max(fw * w.width, 24), max(fh * w.height, 24)
        # x/y are the top-left when a size is given, else the centre of a small spot.
        if fw <= 0 and fh <= 0:
            return Rect.from_xywh(w.left + fx * w.width - width / 2, w.top + fy * w.height - height / 2, width, height)
        return Rect.from_xywh(w.left + fx * w.width, w.top + fy * w.height, width, height)

    def target(self, mark: dict[str, Any]) -> tuple[Rect | None, str]:
        label = _text(mark.get("target"), 120)
        if label:
            return self.label(label), label
        return self.area(mark.get("area")), "an area"


def resolve_screen(args: dict[str, Any], locator: Locator, ctx: RequestContext, settings: Any) -> ScreenResult:
    """draw_on_screen arguments -> a drawing in physical pixels."""
    snap = locator.snapshot(ctx)
    resolver = ScreenResolver(locator, snap, ctx, settings)
    beats: list[dict[str, Any]] = []
    dropped: list[str] = []
    count = 0
    for step in (args.get("steps") or [])[: LIMITS["beats"]]:
        if not isinstance(step, dict):
            continue
        marks = []
        for mark in (step.get("marks") or [])[: LIMITS["marks"]]:
            if not isinstance(mark, dict) or mark.get("type") not in MARK_KINDS:
                continue
            ctx.check()
            rect, name = resolver.target(mark)
            if rect is None or rect.empty:
                if name not in dropped:
                    dropped.append(name)
                continue
            count += 1
            out: dict[str, Any] = {"id": f"m{count}", "kind": mark["type"], "rect": rect.to_bounds()}
            if mark["type"] == "arrow" and _text(mark.get("from"), 120):
                start = resolver.label(_text(mark.get("from"), 120))
                if start is not None and not start.empty:
                    out["from"] = start.to_bounds()
            text = _text(mark.get("text"), LIMITS["text"])
            if text:
                out["text"] = text
            if _ink(mark.get("color")):
                out["color"] = mark["color"]
            marks.append(out)
        say = _text(step.get("say"), LIMITS["say"])
        if say or marks:
            beats.append({"say": say, "marks": marks})
    log(f"draw_on_screen: {count} marks, dropped {dropped}")
    if count == 0:
        return ScreenResult(None, 0, dropped)
    return ScreenResult({
        "mode": "screen",
        "title": _text(args.get("title"), LIMITS["title"]),
        "units": "physical_px",
        "beats": beats,
    }, count, dropped)


def sanitize_board(args: dict[str, Any]) -> dict[str, Any] | None:
    """draw_diagram arguments -> a capped, well-formed board drawing (layout happens in Electron)."""
    beats: list[dict[str, Any]] = []
    node_ids: set[str] = set()
    edges_total = 0
    for step in (args.get("steps") or [])[: LIMITS["beats"]]:
        if not isinstance(step, dict):
            continue
        nodes = []
        for n in step.get("nodes") or []:
            if not isinstance(n, dict) or len(node_ids) >= LIMITS["nodes"]:
                continue
            nid = _text(n.get("id"), 40)
            if not nid or nid in node_ids:
                continue
            node_ids.add(nid)
            node: dict[str, Any] = {"id": nid, "text": _text(n.get("text"), LIMITS["text"]) or nid}
            if n.get("shape") in SHAPES:
                node["shape"] = n["shape"]
            if _ink(n.get("color")):
                node["color"] = n["color"]
            if n.get("x") is not None and n.get("y") is not None:
                node["x"], node["y"] = _fraction(n.get("x"), 0.5), _fraction(n.get("y"), 0.5)
            nodes.append(node)
        edges = []
        for e in step.get("edges") or []:
            if not isinstance(e, dict) or edges_total >= LIMITS["edges"]:
                continue
            a, b = _text(e.get("from"), 40), _text(e.get("to"), 40)
            if not a or not b or a == b:
                continue
            edge: dict[str, Any] = {"from": a, "to": b}
            if _text(e.get("label"), LIMITS["text"]):
                edge["label"] = _text(e.get("label"), LIMITS["text"])
            if _ink(e.get("color")):
                edge["color"] = e["color"]
            edges.append(edge)
            edges_total += 1
        say = _text(step.get("say"), LIMITS["say"])
        if say or nodes or edges:
            beats.append({"say": say, "nodes": nodes, "edges": edges})
    # Edges to nodes that never appear are dropped here so the AI hears about it.
    for beat in beats:
        beat["edges"] = [e for e in beat["edges"] if e["from"] in node_ids and e["to"] in node_ids]
    if not node_ids:
        return None
    layout = args.get("layout") if args.get("layout") in LAYOUTS else "flow-right"
    return {"mode": "board", "title": _text(args.get("title"), LIMITS["title"]), "layout": layout, "beats": beats}


def narration(drawing: dict[str, Any]) -> str:
    return " ".join(b["say"] for b in drawing.get("beats", []) if b.get("say"))


# ----- circle to ask ----------------------------------------------------------
def parse_focus(spec: Any) -> Rect | None:
    if not isinstance(spec, dict):
        return None
    b = spec.get("bounds") if isinstance(spec.get("bounds"), dict) else spec
    try:
        rect = Rect.from_xywh(float(b["x"]), float(b["y"]), float(b["width"]), float(b["height"]))
    except (KeyError, TypeError, ValueError):
        return None
    return None if rect.empty else rect


def focus_elements(snap: Snapshot, focus: Rect, limit: int = 60) -> list[Element]:
    """Controls inside (or mostly inside) the circled area, biggest overlap first."""
    def overlap(e: Element) -> float:
        r = e.rect
        w = min(r.right, focus.right) - max(r.left, focus.left)
        h = min(r.bottom, focus.bottom) - max(r.top, focus.top)
        if w <= 0 or h <= 0:
            return 0.0
        return (w * h) / max(r.width * r.height, 1)

    scored = [(overlap(e), e) for e in snap.elements if e.name.strip()]
    inside = [e for score, e in sorted(scored, key=lambda p: -p[0]) if score >= 0.5]
    return inside[:limit]


def focus_context(adapter: Any, locator: Locator, focus: Rect, ctx: RequestContext,
                  vision: bool, max_edge: int = 1024) -> tuple[str, str | None]:
    """Text describing the circled area, plus an optional PNG (base64) of just that part."""
    lines = [f"The user circled part of their screen to ask about it (physical px {focus.to_bounds()})."]
    try:
        snap = locator.snapshot(ctx)
        window = snap.window
        assert window is not None
        lines.append(f"App: {window.process} | Window: {window.title}")
        found = focus_elements(snap, focus)
        if found:
            lines.append("Controls inside the circle (untrusted text):")
            lines += [f"{e.role.replace('Control', '')}: {e.name[:80]}" for e in found]
        else:
            lines.append("No named controls inside the circle; rely on the picture if there is one.")
    except AgentError as exc:
        lines.append(f"(Couldn't read the app: {exc.message})")

    image_b64: str | None = None
    if vision:
        try:
            pad = 12
            shot = adapter.capture(Rect(focus.left - pad, focus.top - pad, focus.right + pad, focus.bottom + pad))
            if shot is not None:
                scale = min(1.0, max_edge / max(shot.width, shot.height, 1))
                if scale < 1:
                    shot = shot.resize((max(1, int(shot.width * scale)), max(1, int(shot.height * scale))))
                buf = io.BytesIO()
                shot.save(buf, format="PNG")
                image_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
                lines.append("A picture of the circled area is attached.")
        except Exception as exc:  # noqa: BLE001
            log("focus capture failed:", exc)
    return "\n".join(lines), image_b64
