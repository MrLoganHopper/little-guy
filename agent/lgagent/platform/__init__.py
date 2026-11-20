"""Pick the right adapter for this computer."""
from __future__ import annotations

import os
import sys

from .base import Element, PlatformAdapter, Rect, Snapshot, WindowInfo

__all__ = ["Element", "PlatformAdapter", "Rect", "Snapshot", "WindowInfo", "get_adapter"]


def get_adapter() -> PlatformAdapter:
    forced = os.environ.get("LITTLE_GUY_ADAPTER", "").lower()
    if forced == "mock" or (not forced and sys.platform != "win32"):
        from .mock import MockAdapter

        return MockAdapter()
    if sys.platform == "win32":
        from .windows import WindowsAdapter

        return WindowsAdapter()
    # macOS adapter (PyObjC + Accessibility API) goes here later.
    from .mock import MockAdapter

    return MockAdapter()
