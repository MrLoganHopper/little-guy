"""Windows adapter: Microsoft UI Automation + Win32 + mss screenshots.

Everything here returns physical pixels (the process is per-monitor DPI
aware, see dpi.py).

Tip: `python tools/inspect_window.py` prints what this adapter sees, which is
the fastest way to learn whether an app exposes its buttons to accessibility.
"""
from __future__ import annotations

import ctypes
import os
import threading
import time
from ctypes import wintypes
from typing import Any

from ..protocol import log
from .base import Element, PlatformAdapter, Rect, WindowInfo

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
dwmapi = ctypes.WinDLL("dwmapi")

user32.GetForegroundWindow.restype = wintypes.HWND
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsIconic.argtypes = [wintypes.HWND]
user32.GetPhysicalCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
user32.GetAsyncKeyState.restype = ctypes.c_short
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
dwmapi.DwmGetWindowAttribute.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.QueryFullProcessImageNameW.argtypes = [
    wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

_DWMWA_EXTENDED_FRAME_BOUNDS = 9
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

# Windows that are never "the app the user means".
_IGNORED_CLASSES = {"Shell_TrayWnd", "Shell_SecondaryTrayWnd", "NotifyIconOverflowWindow"}

# UI Automation property ids (UIAutomationClient.h)
_UIA_BOUNDING_RECT = 30001
_UIA_CONTROL_TYPE = 30003
_UIA_NAME = 30005
_UIA_IS_ENABLED = 30010
_UIA_AUTOMATION_ID = 30011
_UIA_IS_OFFSCREEN = 30022
_TREE_SCOPE_DESCENDANTS = 4


def _pid(hwnd: int) -> int:
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return pid.value


def _title(hwnd: int) -> str:
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def _class(hwnd: int) -> str:
    buf = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(hwnd, buf, 256)
    return buf.value


def _rect(hwnd: int) -> Rect:
    r = wintypes.RECT()
    # Extended frame bounds exclude the invisible resize border on Windows 10/11.
    hr = dwmapi.DwmGetWindowAttribute(hwnd, _DWMWA_EXTENDED_FRAME_BOUNDS, ctypes.byref(r), ctypes.sizeof(r))
    if hr != 0:
        user32.GetWindowRect(hwnd, ctypes.byref(r))
    return Rect(r.left, r.top, r.right, r.bottom)


def _process_name(pid: int) -> str:
    handle = kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return ""
    try:
        size = wintypes.DWORD(1024)
        buf = ctypes.create_unicode_buffer(size.value)
        if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return os.path.basename(buf.value)
        return ""
    finally:
        kernel32.CloseHandle(handle)


class _ForegroundTracker(threading.Thread):
    """Remembers the last foreground window that isn't Little Guy.

    When you click Little Guy, his overlay becomes the foreground window, so we
    need to remember which app you were in a moment before.
    """

    def __init__(self, ignored_pids: set[int], interval: float = 0.25) -> None:
        super().__init__(name="lg-foreground", daemon=True)
        self.ignored_pids = ignored_pids
        self.interval = interval
        self.last: int | None = None
        self._stop = threading.Event()

    def poll(self) -> None:
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return
        if _pid(hwnd) in self.ignored_pids or _class(hwnd) in _IGNORED_CLASSES:
            return
        self.last = int(hwnd)

    def run(self) -> None:
        while not self._stop.is_set():
            try:
                self.poll()
            except Exception as exc:  # noqa: BLE001
                log("foreground tracker:", exc)
            self._stop.wait(self.interval)

    def stop(self) -> None:
        self._stop.set()


class WindowsAdapter(PlatformAdapter):
    name = "windows-uia"

    def __init__(self) -> None:
        self._tracker: _ForegroundTracker | None = None
        self._auto: Any = None
        self._auto_error: str | None = None

    # ----- lifecycle ----------------------------------------------------
    def start(self, parent_pid: int | None) -> None:
        ignored = {os.getpid()}
        if parent_pid:
            ignored.add(parent_pid)
        self._tracker = _ForegroundTracker(ignored)
        self._tracker.poll()
        self._tracker.start()

    def stop(self) -> None:
        if self._tracker:
            self._tracker.stop()

    def _uia(self) -> Any:
        if self._auto is None and self._auto_error is None:
            try:
                import uiautomation as auto  # imported lazily, after DPI setup

                self._auto = auto
            except Exception as exc:  # noqa: BLE001
                self._auto_error = str(exc)
                log("uiautomation unavailable:", exc)
        return self._auto

    @property
    def uia_available(self) -> bool:
        return self._uia() is not None

    # ----- windows ------------------------------------------------------
    def target_window(self) -> WindowInfo | None:
        hwnd = self._tracker.last if self._tracker else None
        if hwnd is None:
            fg = user32.GetForegroundWindow()
            hwnd = int(fg) if fg else None
        if not hwnd or not user32.IsWindow(hwnd) or not user32.IsWindowVisible(hwnd):
            return None
        if user32.IsIconic(hwnd):
            return None  # minimized
        pid = _pid(hwnd)
        return WindowInfo(int(hwnd), _title(hwnd), _process_name(pid), _rect(hwnd))

    def cursor_position(self) -> tuple[int, int]:
        pt = wintypes.POINT()
        user32.GetPhysicalCursorPos(ctypes.byref(pt))
        return (pt.x, pt.y)

    def wait_for_click(self, rect: Rect, ctx: Any, timeout: float) -> bool:
        """Watch the primary mouse button; True when it goes down inside rect."""
        swapped = bool(user32.GetSystemMetrics(23))  # SM_SWAPBUTTON
        button = 0x02 if swapped else 0x01  # VK_RBUTTON / VK_LBUTTON

        def down() -> bool:
            return bool(user32.GetAsyncKeyState(button) & 0x8000)

        was_down = down()
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            ctx.check()
            now_down = down()
            if now_down and not was_down:
                x, y = self.cursor_position()
                if rect.contains_point(x, y):
                    return True
            was_down = now_down
            time.sleep(0.025)
        return False

    # ----- elements -----------------------------------------------------
    def elements(self, window: WindowInfo, limit: int = 4000) -> list[Element]:
        auto = self._uia()
        if auto is None:
            return []
        with auto.UIAutomationInitializerInThread():
            try:
                found = self._elements_cached(auto, window, limit)
            except Exception as exc:  # noqa: BLE001
                log("cached UIA query failed, falling back to tree walk:", exc)
                found = self._elements_walk(auto, window, limit)
        return found

    def _keep(self, name: str, rect: Rect, offscreen: bool, window: WindowInfo) -> bool:
        return bool(name.strip()) and not offscreen and not rect.empty and rect.intersects(window.rect)

    def _elements_cached(self, auto: Any, window: WindowInfo, limit: int) -> list[Element]:
        """One cross-process call that fetches every property we need (fast)."""
        # The helper class lives in the inner module and isn't re-exported by the package.
        inner = getattr(auto, "uiautomation", auto)
        client = getattr(inner, "_AutomationClient", None) or auto._AutomationClient
        client = client.instance()
        uia = client.IUIAutomation
        request = uia.CreateCacheRequest()
        for prop in (_UIA_NAME, _UIA_CONTROL_TYPE, _UIA_BOUNDING_RECT, _UIA_IS_OFFSCREEN,
                     _UIA_AUTOMATION_ID, _UIA_IS_ENABLED):
            request.AddProperty(prop)
        root = uia.ElementFromHandle(window.handle)
        found = root.FindAllBuildCache(_TREE_SCOPE_DESCENDANTS, uia.CreateTrueCondition(), request)
        type_names = getattr(auto, "ControlTypeNames", None) or getattr(inner, "ControlTypeNames", {})

        out: list[Element] = []
        for i in range(found.Length):
            el = found.GetElement(i)
            name = el.CachedName or ""
            r = el.CachedBoundingRectangle
            rect = Rect(r.left, r.top, r.right, r.bottom)
            if not self._keep(name, rect, bool(el.CachedIsOffscreen), window):
                continue
            role = type_names.get(el.CachedControlType, f"Control{el.CachedControlType}")
            out.append(Element(name.strip(), role, rect, el.CachedAutomationId or "", bool(el.CachedIsEnabled)))
            if len(out) >= limit:
                break
        return out

    def _elements_walk(self, auto: Any, window: WindowInfo, limit: int) -> list[Element]:
        """Slower fallback using the uiautomation helper API."""
        root = auto.ControlFromHandle(window.handle)
        out: list[Element] = []
        deadline = time.perf_counter() + 4.0
        for ctrl, _depth in auto.WalkControl(root, includeTop=False, maxDepth=40):
            if time.perf_counter() > deadline:
                log("tree walk hit its time limit")
                break
            r = ctrl.BoundingRectangle
            rect = Rect(r.left, r.top, r.right, r.bottom)
            name = ctrl.Name or ""
            if not self._keep(name, rect, bool(ctrl.IsOffscreen), window):
                continue
            out.append(Element(name.strip(), ctrl.ControlTypeName, rect, ctrl.AutomationId or "", bool(ctrl.IsEnabled)))
            if len(out) >= limit:
                break
        return out

    # ----- screenshots --------------------------------------------------
    def capture(self, rect: Rect) -> Any:
        try:
            import mss
            from PIL import Image
        except ImportError as exc:
            log("screenshots need mss and Pillow:", exc)
            return None
        with mss.mss() as sct:
            shot = sct.grab({"left": rect.left, "top": rect.top, "width": rect.width, "height": rect.height})
            return Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
