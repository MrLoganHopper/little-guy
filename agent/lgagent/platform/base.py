"""The contract every operating-system adapter fulfils.

All rectangles are in PHYSICAL screen pixels. Electron converts them.
A future macOS adapter would implement the same class with PyObjC.
"""
from __future__ import annotations

import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class Rect:
    left: int
    top: int
    right: int
    bottom: int

    @property
    def width(self) -> int:
        return self.right - self.left

    @property
    def height(self) -> int:
        return self.bottom - self.top

    @property
    def center(self) -> tuple[int, int]:
        return (self.left + self.width // 2, self.top + self.height // 2)

    @property
    def empty(self) -> bool:
        return self.width <= 0 or self.height <= 0

    def contains_point(self, x: float, y: float) -> bool:
        return self.left <= x < self.right and self.top <= y < self.bottom

    def intersects(self, other: "Rect") -> bool:
        return not (
            other.left >= self.right
            or other.right <= self.left
            or other.top >= self.bottom
            or other.bottom <= self.top
        )

    def to_bounds(self) -> dict[str, int]:
        return {"x": self.left, "y": self.top, "width": self.width, "height": self.height}

    @staticmethod
    def from_xywh(x: float, y: float, w: float, h: float) -> "Rect":
        return Rect(int(round(x)), int(round(y)), int(round(x + w)), int(round(y + h)))


@dataclass(frozen=True)
class Element:
    name: str
    role: str  # e.g. "ButtonControl", "MenuItemControl"
    rect: Rect
    automation_id: str = ""
    enabled: bool = True


@dataclass(frozen=True)
class WindowInfo:
    handle: int
    title: str
    process: str
    rect: Rect

    def describe(self) -> dict[str, Any]:
        return {"title": self.title, "process": self.process, "bounds": self.rect.to_bounds()}


@dataclass
class Snapshot:
    window: WindowInfo | None
    elements: list[Element] = field(default_factory=list)
    elapsed_ms: float = 0.0


class PlatformAdapter(ABC):
    name = "base"

    def start(self, parent_pid: int | None) -> None:
        """Begin any background tracking (e.g. remembering the user's app)."""

    def stop(self) -> None:
        pass

    @abstractmethod
    def target_window(self) -> WindowInfo | None:
        """The app the user is working in (never Little Guy's own overlay)."""

    @abstractmethod
    def elements(self, window: WindowInfo, limit: int = 4000) -> list[Element]:
        """Visible, named UI elements inside the window."""

    @abstractmethod
    def capture(self, rect: Rect) -> Any:
        """Screenshot of a screen region as a PIL Image, or None."""

    @abstractmethod
    def cursor_position(self) -> tuple[int, int]:
        ...

    def wait_for_click(self, rect: Rect, ctx: Any, timeout: float) -> bool:
        """Block until the user clicks inside rect (True) or timeout (False).

        ctx.check() is called often so cancelling stops the wait. Platforms
        that can't watch the mouse just wait out the timeout.
        """
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            ctx.check()
            time.sleep(0.1)
        return False

    def window_unchanged(self, window: WindowInfo) -> bool:
        """True if the window is still in front and hasn't moved or resized."""
        now = self.target_window()
        return now is not None and now.handle == window.handle and now.rect == window.rect

    def snapshot(self, limit: int = 4000) -> Snapshot:
        start = time.perf_counter()
        window = self.target_window()
        elements = self.elements(window, limit) if window else []
        elapsed = (time.perf_counter() - start) * 1000
        return Snapshot(window, elements, elapsed)
