"""A fake screen for tests and for running the agent on non-Windows machines.

Force it on Windows with the environment variable LITTLE_GUY_ADAPTER=mock.
"""
from __future__ import annotations

from typing import Any

from .base import Element, PlatformAdapter, Rect, WindowInfo

_WINDOW = WindowInfo(
    handle=1001,
    title="Documents - File Explorer",
    process="explorer.exe",
    rect=Rect(100, 80, 1400, 900),
)

_ELEMENTS = [
    Element("New", "SplitButtonControl", Rect(120, 140, 190, 172)),
    Element("Cut", "ButtonControl", Rect(200, 140, 232, 172)),
    Element("Copy", "ButtonControl", Rect(236, 140, 268, 172)),
    Element("Paste", "ButtonControl", Rect(272, 140, 304, 172)),
    Element("Rename", "ButtonControl", Rect(308, 140, 340, 172)),
    Element("Share", "ButtonControl", Rect(344, 140, 376, 172)),
    Element("Delete", "ButtonControl", Rect(380, 140, 412, 172)),
    Element("Sort", "SplitButtonControl", Rect(430, 140, 500, 172)),
    Element("View", "SplitButtonControl", Rect(504, 140, 574, 172)),
    Element("See more", "ButtonControl", Rect(580, 140, 612, 172)),
    Element("Search Documents", "EditControl", Rect(1100, 100, 1380, 128)),
    Element("Address: Documents", "ToolBarControl", Rect(200, 100, 1090, 128)),
    Element("Name", "HeaderItemControl", Rect(330, 190, 700, 214)),
    Element("Date modified", "HeaderItemControl", Rect(700, 190, 900, 214)),
    Element("Type", "HeaderItemControl", Rect(900, 190, 1050, 214)),
    Element("Size", "HeaderItemControl", Rect(1050, 190, 1150, 214)),
    Element("Folder Options", "ButtonControl", Rect(0, 0, 0, 0)),  # empty: filtered out
    Element("Project notes.docx", "ListItemControl", Rect(330, 220, 1150, 244)),
    Element("Exports", "ListItemControl", Rect(330, 248, 1150, 272)),
    Element("Home", "TreeItemControl", Rect(110, 220, 320, 244)),
    Element("Desktop", "TreeItemControl", Rect(110, 248, 320, 272)),
    Element("Downloads", "TreeItemControl", Rect(110, 276, 320, 300)),
    Element("Details pane", "ButtonControl", Rect(1300, 140, 1332, 172)),
]


class MockAdapter(PlatformAdapter):
    name = "mock"

    def __init__(
        self,
        window: WindowInfo | None = _WINDOW,
        elements: list[Element] | None = None,
        cursor: tuple[int, int] = (640, 360),
    ) -> None:
        self.window = window
        self._elements = list(_ELEMENTS if elements is None else elements)
        self.cursor = cursor
        self.click_after: float | None = None  # tests: simulate a click on the target

    def target_window(self) -> WindowInfo | None:
        return self.window

    def elements(self, window: WindowInfo, limit: int = 4000) -> list[Element]:
        visible = [e for e in self._elements if not e.rect.empty and e.rect.intersects(window.rect)]
        return visible[:limit]

    def capture(self, rect: Rect) -> Any:
        try:
            from PIL import Image
        except ImportError:
            return None
        return Image.new("RGB", (max(rect.width, 1), max(rect.height, 1)), (240, 240, 240))

    def cursor_position(self) -> tuple[int, int]:
        return self.cursor

    def wait_for_click(self, rect: Rect, ctx: Any, timeout: float) -> bool:
        import time

        if self.click_after is None:
            return super().wait_for_click(rect, ctx, timeout)
        end = time.monotonic() + self.click_after
        while time.monotonic() < end:
            ctx.check()
            time.sleep(0.01)
        return True
