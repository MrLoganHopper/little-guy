"""Step-by-step tutorials from customize/tutorials/*.jsonc.

A step can find its target three ways (see docs/CUSTOMIZING.md):
  "find":   "New folder"            live, by accessibility/AI (optional "role")
  "at":     {"x": 0.12, "y": 0.08}   scripted, fraction of the app window
  "screen": {"x":..,"y":..,"width":..,"height":..}  scripted, physical px
A step with none of these just talks. "fallback" can hold an "at" or
"screen" that is used when "find" fails (the demo safety net).

"check" (optional) says how to tell the step worked, so Little Guy doesn't
move on too early:
  "check": { "expect": "Fill type shows Image", "visible": "Image" }
"expect" describes the screen when it's done (checked with vision if
needed); "visible" names a control that should then be on screen (checked
with accessibility first, which is fast and free).
"""
from __future__ import annotations

import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import jsonc
from .errors import AgentError
from .platform.base import Rect, WindowInfo
from .protocol import log


def parse_check(raw: Any) -> dict[str, str] | None:
    """{"expect": str, "visible"?: str} or None. A bare string means "expect"."""
    if isinstance(raw, str):
        raw = {"expect": raw}
    if not isinstance(raw, dict):
        return None
    expect = str(raw.get("expect") or "").strip()[:300]
    visible = str(raw.get("visible") or "").strip()[:120]
    if not expect and not visible:
        return None
    out = {"expect": expect or f"{visible} is on screen"}
    if visible:
        out["visible"] = visible
    return out


@dataclass
class Step:
    say: str
    find: str | None = None
    role: str | None = None
    at: dict[str, float] | None = None
    screen: dict[str, float] | None = None
    fallback: dict[str, Any] | None = None
    size: dict[str, float] = field(default_factory=lambda: {"width": 40, "height": 40})
    check: dict[str, str] | None = None

    @staticmethod
    def from_dict(d: dict[str, Any]) -> "Step":
        if "say" not in d:
            raise ValueError("every step needs a 'say'")
        return Step(
            say=str(d["say"]),
            find=d.get("find"),
            role=d.get("role"),
            at=d.get("at"),
            screen=d.get("screen"),
            fallback=d.get("fallback"),
            size=d.get("size") or {"width": 40, "height": 40},
            check=parse_check(d.get("check")),
        )


@dataclass
class Tutorial:
    id: str
    title: str
    steps: list[Step]
    app: str | None = None
    intro: str | None = None

    def summary(self) -> dict[str, Any]:
        return {"id": self.id, "title": self.title, "steps": len(self.steps), "app": self.app}


def scripted_rect(spec: dict[str, Any], window: WindowInfo | None, size: dict[str, float]) -> Rect:
    """Turn {"at": {...}} (window fraction) or {"screen": {...}} (absolute px) into a rect."""
    if "at" in spec:
        at = spec["at"]
        if window is None:
            raise AgentError("no_window", "I need the app window open for this step.")
        w, h = float(size.get("width", 40)), float(size.get("height", 40))
        cx = window.rect.left + float(at["x"]) * window.rect.width
        cy = window.rect.top + float(at["y"]) * window.rect.height
        return Rect.from_xywh(cx - w / 2, cy - h / 2, w, h)
    if "screen" not in spec:
        raise AgentError("bad_tutorial", "A scripted step needs \"at\" or \"screen\".")
    s = spec["screen"]
    return Rect.from_xywh(float(s["x"]), float(s["y"]), float(s.get("width", 40)), float(s.get("height", 40)))


def load_tutorial(path: Path) -> Tutorial:
    data = jsonc.load(path)
    steps = [Step.from_dict(s) for s in data.get("steps", [])]
    if not steps:
        raise ValueError("no steps")
    return Tutorial(
        id=str(data.get("id") or path.stem),
        title=str(data.get("title") or path.stem),
        steps=steps,
        app=data.get("app"),
        intro=data.get("intro"),
    )


class TutorialLibrary:
    def __init__(self) -> None:
        self.directory: Path | None = None
        self.items: dict[str, Tutorial] = {}
        self.errors: dict[str, str] = {}

    def load_dir(self, directory: str | None) -> None:
        self.items.clear()
        self.errors.clear()
        if not directory:
            return
        self.directory = Path(directory)
        if not self.directory.is_dir():
            log("tutorials folder not found:", directory)
            return
        for path in sorted(self.directory.glob("*.json*")):
            try:
                t = load_tutorial(path)
                self.items[t.id] = t
            except Exception as exc:  # noqa: BLE001
                self.errors[path.name] = str(exc)
                log(f"tutorial {path.name} has a problem: {exc}")

    def get(self, tutorial_id: str) -> Tutorial:
        if tutorial_id not in self.items:
            raise AgentError("bad_request", f"I don't know a tutorial called {tutorial_id!r}.")
        return self.items[tutorial_id]


class TutorialSession:
    """The one tutorial currently running."""

    def __init__(self, tutorial: Tutorial) -> None:
        self.tutorial = tutorial
        self.index = 0
        self.lock = threading.Lock()
        self.failed_checks: dict[int, int] = {}  # step index -> failed checks so far

    @property
    def step(self) -> Step:
        return self.tutorial.steps[self.index]

    def info(self) -> dict[str, Any]:
        total = len(self.tutorial.steps)
        return {
            "id": self.tutorial.id,
            "title": self.tutorial.title,
            "index": self.index,
            "total": total,
            "isLast": self.index >= total - 1,
            "hasCheck": self.step.check is not None,
        }
