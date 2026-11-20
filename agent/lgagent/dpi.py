"""Make this process per-monitor DPI aware (Windows).

With per-monitor v2 awareness, UI Automation rectangles, the cursor position
and screenshots all use the same physical pixels. Electron then converts
physical pixels to its own device-independent pixels in one place
(desktop/src/main/coords.ts).

For a packaged build, Microsoft recommends declaring awareness in the
executable manifest instead. The API call is fine while running from a venv.
"""
from __future__ import annotations

import ctypes
import sys

_PER_MONITOR_AWARE_V2 = -4


def make_dpi_aware() -> str:
    """Try to enable per-monitor v2 awareness and report what we ended up with."""
    if sys.platform != "win32":
        return "not-windows"

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    try:
        user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = ctypes.c_bool
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(_PER_MONITOR_AWARE_V2)):
            return "per-monitor-v2"
    except AttributeError:
        pass  # Older than Windows 10 1703

    # The call fails if awareness was already set (for example by a library).
    return current_awareness()


def current_awareness() -> str:
    if sys.platform != "win32":
        return "not-windows"
    user32 = ctypes.WinDLL("user32")
    try:
        user32.GetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        user32.GetAwarenessFromDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        ctx = user32.GetThreadDpiAwarenessContext()
        value = user32.GetAwarenessFromDpiAwarenessContext(ctx)
    except AttributeError:
        return "unknown"
    return {0: "unaware", 1: "system-aware", 2: "per-monitor"}.get(value, f"unknown({value})")
