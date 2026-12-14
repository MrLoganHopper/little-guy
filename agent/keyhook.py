"""Little Guy's push-to-talk key helper (Windows).

Electron starts this script as its own process and reads one JSON object
per line from its stdout. It installs a low-level keyboard hook and tells a
bare L *tap* (typed normally) from an L *hold* (talk to Little Guy):

    {"type": "ptt_down", "t": ..., "ctx": {"typing": false, "fgRect": {...}, "fgProcess": "explorer.exe"}}
    {"type": "ptt_up", "t": ...}
    {"type": "ptt_cancel", "t": ..., "reason": "escape" | "max_hold" | "reset"}

Electron writes commands to stdin: config, pause, resume, inject_l, reset.
The script exits when stdin closes, and Windows removes the hook with it.

PRIVACY: this program never logs, stores or sends which keys you press. It
only reports push-to-talk events. Its stderr log has lifecycle lines only.

Why a separate process: the hook callback must answer within Windows'
LowLevelHooksTimeout or the hook is silently removed. Keeping it away from
the busy agent process keeps it fast. Design and rationale:
specs/v3-voice-interaction/STATE_MACHINE.md section 3 and RESEARCH.md R-B.

The decision logic is the pure class KeyFilter (tested on any OS in
tests/test_keyhook_filter.py). The Win32 plumbing below it is a thin adapter.
"""
from __future__ import annotations

import json
import queue
import sys
import threading
import time
from dataclasses import dataclass, field
from typing import Any

VERSION = "1"
MAGIC = 0x4C475054  # "LGPT": tags the key presses we re-inject so we can recognize them

VK_L = 0x4C
VK_ESCAPE = 0x1B
VK_RCONTROL = 0xA3
MODIFIERS = {
    0x10, 0x11, 0x12,  # Shift, Ctrl, Alt (generic)
    0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5,  # left/right Shift, Ctrl, Alt
    0x5B, 0x5C,  # left/right Windows key
}
ALT_KEYS = {"rightctrl": VK_RCONTROL}

IDLE, PENDING, ACTIVE, SWALLOW = "IDLE", "PENDING", "ACTIVE", "SWALLOW_UNTIL_UP"


# ---------------------------------------------------------------------------
# Pure decision logic
# ---------------------------------------------------------------------------
@dataclass
class KeyEvent:
    vk: int
    scan: int
    down: bool
    time: int  # ms, from KBDLLHOOKSTRUCT.time
    injected: bool = False
    extended: bool = False


@dataclass
class Context:
    """What the user is looking at, refreshed by the watcher thread."""

    typing: bool = False  # a text field has the caret
    blocked: bool = False  # never intercept here (full screen, remote desktop, IME, ...)
    own_window: bool = False  # Little Guy's own window is focused (typed chat)
    fg_rect: dict[str, int] | None = None
    fg_process: str = ""

    def snapshot(self) -> dict[str, Any]:
        return {"typing": self.typing, "fgRect": self.fg_rect, "fgProcess": self.fg_process}


@dataclass
class Stroke:
    vk: int
    scan: int
    down: bool
    extended: bool = False


@dataclass
class Decision:
    swallow: bool = False
    inject: list[Stroke] = field(default_factory=list)
    emit: list[dict[str, Any]] = field(default_factory=list)
    start_timer: tuple[str, int] | None = None  # (name, ms)
    stop_timers: bool = False


@dataclass
class Config:
    enabled: bool = True
    vk: int = VK_L
    hold_ms: int = 300
    hold_ms_text: int = 400  # 0: never listen while a text field is focused
    burst_ms: int = 250
    max_hold_ms: int = 60000
    alt_vk: int = 0  # 0 = no alternative trigger

    @staticmethod
    def from_msg(msg: dict[str, Any]) -> "Config":
        def num(key: str, default: int, lo: int, hi: int) -> int:
            try:
                return max(lo, min(hi, int(msg.get(key, default))))
            except (TypeError, ValueError):
                return default

        key = str(msg.get("key") or "L").strip().upper()
        vk = ord(key) if len(key) == 1 and ("A" <= key <= "Z" or "0" <= key <= "9") else VK_L
        return Config(
            enabled=msg.get("enabled", True) is not False,
            vk=vk,
            hold_ms=num("holdMs", 300, 150, 2000),
            hold_ms_text=num("holdMsInTextFields", 400, 0, 3000),
            burst_ms=num("burstGateMs", 250, 0, 1000),
            max_hold_ms=num("maxHoldMs", 60000, 5000, 600000),
            alt_vk=ALT_KEYS.get(str(msg.get("altKey") or "").replace(" ", "").lower(), 0),
        )


class KeyFilter:
    """Tap vs hold on one letter key. Call only from the hook thread."""

    def __init__(self, config: Config | None = None) -> None:
        self.config = config or Config()
        self.state = IDLE
        self.mods: set[int] = set()
        self.last_down = -10_000_000  # time of the last physical key-down we saw
        self.pending_scan = 0
        self.pending_ext = False
        self.swallow_esc_up = False
        self.paused: set[str] = set()
        self.ctx_at_press = Context()
        self.alt_state = IDLE  # the optional non-swallowing alternative key
        self.esc_armed = False  # a hands-free voice session is open: Esc cancels it

    # ----- helpers ----------------------------------------------------
    def _letter(self, down: bool) -> Stroke:
        return Stroke(self.config.vk, self.pending_scan, down, self.pending_ext)

    def _passes(self, ev: KeyEvent, ctx: Context) -> bool:
        c = self.config
        if not c.enabled or self.paused or ctx.blocked or ctx.own_window:
            return True
        if self.mods:
            return True
        if ev.time - self.last_down < c.burst_ms:
            return True
        if ctx.typing and c.hold_ms_text == 0:
            return True
        return False

    # ----- events -------------------------------------------------------
    def on_key(self, ev: KeyEvent, ctx: Context) -> Decision:
        if ev.injected:  # ours (tagged) or someone else's (On-Screen Keyboard, AutoHotkey...): never touch
            return Decision()
        vk = ev.vk
        if vk in MODIFIERS:
            if ev.down:
                self.mods.add(vk)
            else:
                self.mods.discard(vk)

        if self.config.alt_vk:
            alt = self._alt_key(ev, ctx)
            if alt is not None:
                return alt

        if vk != self.config.vk:
            return self._other_key(ev)

        if ev.down:
            if self.state == IDLE:
                if self._passes(ev, ctx):
                    self.last_down = ev.time
                    return Decision()
                self.state = PENDING
                self.pending_scan = ev.scan
                self.pending_ext = ev.extended
                self.ctx_at_press = Context(ctx.typing, ctx.blocked, ctx.own_window, ctx.fg_rect, ctx.fg_process)
                hold = self.config.hold_ms_text if ctx.typing else self.config.hold_ms
                return Decision(swallow=True, start_timer=("hold", hold))
            return Decision(swallow=True)  # auto-repeat while held: swallowed in every other state

        # key-up of the letter
        if self.state == PENDING:  # a tap: give the letter back
            self.state = IDLE
            self.last_down = ev.time
            return Decision(swallow=True, inject=[self._letter(True), self._letter(False)], stop_timers=True)
        if self.state == ACTIVE:
            self.state = IDLE
            return Decision(swallow=True, emit=[{"type": "ptt_up", "t": ev.time}], stop_timers=True)
        if self.state == SWALLOW:
            self.state = IDLE
            return Decision(swallow=True, stop_timers=True)
        return Decision()  # its key-down was passed through, so its key-up is too

    def _other_key(self, ev: KeyEvent) -> Decision:
        if ev.down and self.state == PENDING:
            # Typing rollover ("lo"): the letter first, then this key, in one batch so order is kept.
            self.state = SWALLOW
            self.last_down = ev.time
            return Decision(swallow=True, stop_timers=True, inject=[
                self._letter(True), self._letter(False), Stroke(ev.vk, ev.scan, True, ev.extended)])
        if ev.vk == VK_ESCAPE:
            if ev.down and self.esc_armed and self.state == IDLE and self.alt_state == IDLE:
                # A hands-free session (woken by name) is open: Esc cancels it. The key still
                # reaches the app; nothing is swallowed when no key started the session.
                self.esc_armed = False
                return Decision(emit=[{"type": "ptt_cancel", "t": ev.time, "reason": "escape"}])
            if ev.down and self.state == ACTIVE:
                self.state = SWALLOW
                self.swallow_esc_up = True
                return Decision(swallow=True, stop_timers=True,
                                emit=[{"type": "ptt_cancel", "t": ev.time, "reason": "escape"}])
            if not ev.down and self.swallow_esc_up:
                self.swallow_esc_up = False
                return Decision(swallow=True)
        if ev.down:
            self.last_down = ev.time
        return Decision()

    def _alt_key(self, ev: KeyEvent, ctx: Context) -> Decision | None:
        """Optional hold-Right-Ctrl trigger. Observed only, never swallowed."""
        alt = self.config.alt_vk
        if ev.vk == alt:
            if ev.down and self.alt_state == IDLE and self.state == IDLE and not self.paused \
                    and self.config.enabled and not ctx.blocked and not ctx.own_window:
                self.alt_state = PENDING
                self.ctx_at_press = Context(ctx.typing, ctx.blocked, ctx.own_window, ctx.fg_rect, ctx.fg_process)
                return Decision(start_timer=("alt", self.config.hold_ms))
            if not ev.down:
                was, self.alt_state = self.alt_state, IDLE
                if was == ACTIVE:
                    return Decision(emit=[{"type": "ptt_up", "t": ev.time}], stop_timers=True)
                if was == PENDING:
                    return Decision(stop_timers=True)
            return Decision()
        if ev.down and self.alt_state == PENDING:  # a chord like Ctrl+C: not push-to-talk
            self.alt_state = IDLE
            return None if ev.vk != VK_ESCAPE else Decision(stop_timers=True)
        if ev.down and ev.vk == VK_ESCAPE and self.alt_state == ACTIVE:
            self.alt_state = SWALLOW
            return Decision(swallow=True, stop_timers=True,
                            emit=[{"type": "ptt_cancel", "t": ev.time, "reason": "escape"}])
        return None

    def on_timer(self, name: str, now: int) -> Decision:
        if name == "hold" and self.state == PENDING:
            self.state = ACTIVE
            return Decision(emit=[{"type": "ptt_down", "t": now, "ctx": self.ctx_at_press.snapshot()}],
                            start_timer=("max", self.config.max_hold_ms))
        if name == "alt" and self.alt_state == PENDING:
            self.alt_state = ACTIVE
            return Decision(emit=[{"type": "ptt_down", "t": now, "ctx": self.ctx_at_press.snapshot()}],
                            start_timer=("max", self.config.max_hold_ms))
        if name == "max" and (self.state == ACTIVE or self.alt_state == ACTIVE):
            if self.state == ACTIVE:
                self.state = SWALLOW
            if self.alt_state == ACTIVE:
                self.alt_state = SWALLOW
            return Decision(emit=[{"type": "ptt_cancel", "t": now, "reason": "max_hold"}])
        return Decision()

    def reset(self, now: int, reason: str = "reset") -> Decision:
        """Lock screen, desktop switch, resume from sleep: forget everything held."""
        active = self.state == ACTIVE or self.alt_state == ACTIVE
        self.state = IDLE
        self.alt_state = IDLE
        self.mods.clear()
        self.swallow_esc_up = False
        emit = [{"type": "ptt_cancel", "t": now, "reason": reason}] if active else []
        return Decision(emit=emit, stop_timers=True)

    def inject_letter(self) -> Decision:
        """A misfire in a text field: type the letter the user probably meant (SPEC D-21)."""
        if self.state != IDLE:
            return Decision()
        return Decision(inject=[self._letter(True), self._letter(False)])


# ---------------------------------------------------------------------------
# Win32 adapter
# ---------------------------------------------------------------------------
def log(*parts: Any) -> None:
    print("[keyhook]", *parts, file=sys.stderr, flush=True)


class Output:
    """The only writer of stdout."""

    def __init__(self) -> None:
        self.q: queue.SimpleQueue[dict[str, Any]] = queue.SimpleQueue()
        threading.Thread(target=self._run, name="keyhook-writer", daemon=True).start()

    def put(self, msg: dict[str, Any]) -> None:
        self.q.put(msg)

    def _run(self) -> None:
        out = sys.stdout
        while True:
            msg = self.q.get()
            try:
                out.write(json.dumps(msg, separators=(",", ":")) + "\n")
                out.flush()
            except (OSError, ValueError):
                return


def run_windows() -> int:  # pragma: no cover - needs Windows
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    shell32 = ctypes.WinDLL("shell32")
    dwmapi = ctypes.WinDLL("dwmapi")

    LRESULT = wintypes.LPARAM
    ULONG_PTR = ctypes.c_size_t
    WH_KEYBOARD_LL = 13
    WM_KEYDOWN, WM_SYSKEYDOWN = 0x0100, 0x0104
    WM_TIMER, WM_QUIT, WM_APP = 0x0113, 0x0012, 0x8000
    LLKHF_EXTENDED, LLKHF_INJECTED = 0x01, 0x10
    INPUT_KEYBOARD, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP = 1, 0x0001, 0x0002

    class KBDLLHOOKSTRUCT(ctypes.Structure):
        _fields_ = [("vkCode", wintypes.DWORD), ("scanCode", wintypes.DWORD), ("flags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]

    class MOUSEINPUT(ctypes.Structure):
        _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                    ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]

    class HARDWAREINPUT(ctypes.Structure):
        _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]

    class _U(ctypes.Union):
        _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

    class INPUT(ctypes.Structure):
        _fields_ = [("type", wintypes.DWORD), ("u", _U)]

    class GUITHREADINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("flags", wintypes.DWORD), ("hwndActive", wintypes.HWND),
                    ("hwndFocus", wintypes.HWND), ("hwndCapture", wintypes.HWND), ("hwndMenuOwner", wintypes.HWND),
                    ("hwndMoveSize", wintypes.HWND), ("hwndCaret", wintypes.HWND), ("rcCaret", wintypes.RECT)]

    class STICKYKEYS(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("dwFlags", wintypes.DWORD)]

    class FILTERKEYS(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("dwFlags", wintypes.DWORD), ("iWaitMSec", wintypes.DWORD),
                    ("iDelayMSec", wintypes.DWORD), ("iRepeatMSec", wintypes.DWORD),
                    ("iBounceMSec", wintypes.DWORD)]

    HOOKPROC = ctypes.WINFUNCTYPE(LRESULT, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)
    user32.SetWindowsHookExW.argtypes = [ctypes.c_int, HOOKPROC, wintypes.HINSTANCE, wintypes.DWORD]
    user32.SetWindowsHookExW.restype = wintypes.HHOOK
    user32.CallNextHookEx.argtypes = [wintypes.HHOOK, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM]
    user32.CallNextHookEx.restype = LRESULT
    user32.UnhookWindowsHookEx.argtypes = [wintypes.HHOOK]
    user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
    user32.SendInput.restype = wintypes.UINT
    user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
    user32.PeekMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT,
                                    wintypes.UINT]
    user32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.SetTimer.argtypes = [wintypes.HWND, ULONG_PTR, wintypes.UINT, ctypes.c_void_p]
    user32.SetTimer.restype = ULONG_PTR
    user32.KillTimer.argtypes = [wintypes.HWND, ULONG_PTR]
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.GetGUIThreadInfo.argtypes = [wintypes.DWORD, ctypes.POINTER(GUITHREADINFO)]
    user32.GetKeyboardLayout.argtypes = [wintypes.DWORD]
    user32.GetKeyboardLayout.restype = ctypes.c_void_p
    user32.SystemParametersInfoW.argtypes = [wintypes.UINT, wintypes.UINT, ctypes.c_void_p, wintypes.UINT]
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
    user32.MonitorFromWindow.restype = wintypes.HMONITOR
    user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.GetWindowLongW.restype = wintypes.LONG
    user32.IsZoomed.argtypes = [wintypes.HWND]

    class MONITORINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT),
                    ("dwFlags", wintypes.DWORD)]

    user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(MONITORINFO)]
    dwmapi.DwmGetWindowAttribute.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
    kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    kernel32.GetModuleHandleW.restype = wintypes.HMODULE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
                                                    ctypes.POINTER(wintypes.DWORD)]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.GetCurrentThreadId.restype = wintypes.DWORD
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    shell32.SHQueryUserNotificationState.argtypes = [ctypes.POINTER(ctypes.c_int)]

    out = Output()
    filt = KeyFilter()
    ctx = Context()
    own_pid = {"pid": 0}
    pass_apps: set[str] = set()
    commands: queue.SimpleQueue[dict[str, Any]] = queue.SimpleQueue()
    hook_tid = kernel32.GetCurrentThreadId()
    timers: dict[int, str] = {}
    REMOTE_APPS = {"mstsc.exe", "msrdc.exe", "vmconnect.exe", "vmware.exe", "virtualboxvm.exe", "parsecd.exe"}
    CJK = {0x04, 0x11, 0x12}  # Chinese, Japanese, Korean primary language ids

    def emit(msgs: list[dict[str, Any]]) -> None:
        for m in msgs:
            out.put(m)

    def send_input(strokes: list[Stroke]) -> None:
        arr = (INPUT * len(strokes))()
        for i, s in enumerate(strokes):
            flags = (0 if s.down else KEYEVENTF_KEYUP) | (KEYEVENTF_EXTENDEDKEY if s.extended else 0)
            arr[i].type = INPUT_KEYBOARD
            arr[i].u.ki = KEYBDINPUT(s.vk, s.scan, flags, 0, MAGIC)
        user32.SendInput(len(strokes), arr, ctypes.sizeof(INPUT))

    def apply(d: Decision) -> None:
        if d.inject:
            send_input(d.inject)
        if d.stop_timers:
            for tid in list(timers):
                user32.KillTimer(None, tid)
                timers.pop(tid, None)
        if d.start_timer:
            name, ms = d.start_timer
            tid = user32.SetTimer(None, 0, max(1, int(ms)), None)
            if tid:
                timers[int(tid)] = name
        if d.emit:
            emit(d.emit)

    @HOOKPROC
    def hook_proc(n_code: int, w_param: int, l_param: int) -> int:
        if n_code == 0:
            try:
                k = ctypes.cast(l_param, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
                ev = KeyEvent(vk=int(k.vkCode), scan=int(k.scanCode), down=w_param in (WM_KEYDOWN, WM_SYSKEYDOWN),
                              time=int(k.time), injected=bool(k.flags & LLKHF_INJECTED),
                              extended=bool(k.flags & LLKHF_EXTENDED))
                d = filt.on_key(ev, ctx)
                apply(d)
                if d.swallow:
                    return 1
            except Exception as exc:  # noqa: BLE001 - never let the hook die; never log the key
                log("hook error:", type(exc).__name__)
        return user32.CallNextHookEx(None, n_code, w_param, l_param)

    hmod = kernel32.GetModuleHandleW(None)
    state = {"hook": None}

    def install() -> bool:
        if state["hook"]:
            user32.UnhookWindowsHookEx(state["hook"])
        state["hook"] = user32.SetWindowsHookExW(WH_KEYBOARD_LL, hook_proc, hmod, 0)
        return bool(state["hook"])

    # ----- context watcher: polls the foreground app (never inside the hook) -----
    def process_name(pid: int) -> str:
        h = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return ""
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(1024)
            if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                return buf.value.replace("/", "\\").split("\\")[-1].lower()
            return ""
        finally:
            kernel32.CloseHandle(h)

    def accessibility_flag(action: int, struct: Any) -> bool:
        s = struct()
        s.cbSize = ctypes.sizeof(struct)
        if not user32.SystemParametersInfoW(action, ctypes.sizeof(struct), ctypes.byref(s), 0):
            return False
        return bool(s.dwFlags & 1)

    def refresh() -> None:
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return
        pid = wintypes.DWORD()
        tid = user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        proc = process_name(pid.value)
        rect = wintypes.RECT()
        if dwmapi.DwmGetWindowAttribute(hwnd, 9, ctypes.byref(rect), ctypes.sizeof(rect)) != 0:
            rect = wintypes.RECT()
        info = GUITHREADINFO()
        info.cbSize = ctypes.sizeof(GUITHREADINFO)
        typing = bool(user32.GetGUIThreadInfo(tid, ctypes.byref(info)) and info.hwndCaret)
        layout = user32.GetKeyboardLayout(tid) or 0
        lang = int(layout) & 0xFFFF
        cls = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, cls, 256)
        quns = ctypes.c_int(0)
        # Only exclusive full-screen games (3) and presentation mode (4) count.
        # QUNS_BUSY (2) also fires for any topmost window covering a monitor,
        # which includes Little Guy's own transparent overlay, so it would turn
        # voice off everywhere. Borderless full-screen apps are caught by `full`.
        busy = shell32.SHQueryUserNotificationState(ctypes.byref(quns)) == 0 and quns.value in (3, 4)
        # Full screen means a borderless window covering its whole monitor (games,
        # videos, presentations). A normal maximized window keeps its title bar,
        # even when it fills a monitor that has no taskbar or an auto-hiding one.
        full = False
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        if user32.GetMonitorInfoW(user32.MonitorFromWindow(hwnd, 2), ctypes.byref(mi)):
            m = mi.rcMonitor
            covers = rect.left <= m.left and rect.top <= m.top and rect.right >= m.right and rect.bottom >= m.bottom
            style = int(user32.GetWindowLongW(hwnd, -16)) & 0xFFFFFFFF  # GWL_STYLE
            has_caption = (style & 0x00C00000) == 0x00C00000  # WS_CAPTION
            full = covers and not has_caption and not user32.IsZoomed(hwnd) \
                and cls.value not in ("Progman", "WorkerW", "Shell_TrayWnd")
        reasons = []
        if busy:
            reasons.append("a full-screen game or presentation mode is on" if quns.value == 3 else "presentation mode is on")
        if full:
            reasons.append("full-screen window")
        if proc in REMOTE_APPS:
            reasons.append("remote desktop / virtual machine")
        if proc in pass_apps:
            reasons.append("app is in voice.passThroughApps")
        if (lang & 0x3FF) in CJK:
            reasons.append("Chinese/Japanese/Korean keyboard")
        if accessibility_flag(0x003A, STICKYKEYS):
            reasons.append("Sticky Keys is on")
        if accessibility_flag(0x0032, FILTERKEYS):
            reasons.append("Filter Keys is on")
        ctx.typing = typing
        ctx.blocked = bool(reasons)
        ctx.own_window = bool(own_pid["pid"]) and pid.value == own_pid["pid"]
        ctx.fg_process = proc
        ctx.fg_rect = {"x": rect.left, "y": rect.top, "width": rect.right - rect.left,
                       "height": rect.bottom - rect.top} if rect.right > rect.left else None
        # Diagnostics without key data: log only when the *situation* changes.
        if ctx.own_window:
            summary = "L types normally here: Little Guy's own window is focused"
        elif reasons:
            summary = "L types normally here: " + ", ".join(reasons)
        elif typing:
            summary = f"hold L {filt.config.hold_ms_text} ms to talk (a text box has the cursor)"
        else:
            summary = f"hold L {filt.config.hold_ms} ms to talk"
        if summary != last_summary["text"]:
            last_summary["text"] = summary
            log(summary)
        # Electron pauses "listen for my name" while L is blocked (games, presentations, remote desktop).
        # Little Guy's own overlay covers the screen like a full-screen app: never count it.
        why = "" if ctx.own_window else ", ".join(reasons)
        if why != last_summary["why"]:
            last_summary["why"] = why
            out.put({"type": "ctx", "blocked": bool(why), "why": why})

    last_summary = {"text": "", "why": None}

    def watcher() -> None:
        while True:
            try:
                refresh()
            except Exception as exc:  # noqa: BLE001
                log("context refresh failed:", type(exc).__name__)
            time.sleep(0.25)

    # ----- stdin commands, applied on the hook thread ----------------------
    def reader() -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(msg, dict):
                commands.put(msg)
                user32.PostThreadMessageW(hook_tid, WM_APP, 0, 0)
        user32.PostThreadMessageW(hook_tid, WM_QUIT, 0, 0)  # Electron went away

    def handle(msg: dict[str, Any]) -> None:
        kind = msg.get("type")
        now = int(time.monotonic() * 1000)
        if kind == "config":
            filt.config = Config.from_msg(msg)
            own_pid["pid"] = int(msg.get("ownPid") or 0)
            pass_apps.clear()
            pass_apps.update(str(a).lower() for a in (msg.get("passThroughApps") or []))
            log(f"configured: enabled={filt.config.enabled} hold={filt.config.hold_ms}ms")
        elif kind == "pause":
            filt.paused.add(str(msg.get("reason") or "pause"))
        elif kind == "resume":
            filt.paused.discard(str(msg.get("reason") or "pause"))
        elif kind == "arm_esc":
            filt.esc_armed = True
        elif kind == "disarm_esc":
            filt.esc_armed = False
        elif kind == "inject_l":
            apply(filt.inject_letter())
        elif kind == "reset":
            apply(filt.reset(now, "reset"))
            install()

    # ----- main loop -------------------------------------------------------
    msg = wintypes.MSG()
    user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)  # create this thread's message queue
    try:
        kernel32.SetPriorityClass(kernel32.GetCurrentProcess(), 0x8000)  # ABOVE_NORMAL
    except Exception:  # noqa: BLE001
        pass
    threading.Thread(target=watcher, name="keyhook-context", daemon=True).start()
    threading.Thread(target=reader, name="keyhook-stdin", daemon=True).start()
    ok = install()
    out.put({"type": "hello", "version": VERSION, "hook": "installed" if ok else "failed"})
    log("hook installed" if ok else "hook FAILED to install")
    reinstall = user32.SetTimer(None, 0, 60_000, None)

    while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
        if msg.message == WM_APP:
            while True:
                try:
                    handle(commands.get_nowait())
                except queue.Empty:
                    break
        elif msg.message == WM_TIMER:
            tid = int(msg.wParam)
            if tid == int(reinstall):
                if filt.state == IDLE and filt.alt_state == IDLE:
                    install()  # Windows may have removed a slow hook without telling us
            elif tid in timers:
                name = timers.pop(tid)
                user32.KillTimer(None, tid)
                apply(filt.on_timer(name, int(time.monotonic() * 1000)))
    if state["hook"]:
        user32.UnhookWindowsHookEx(state["hook"])
    log("stopped")
    return 0


def main() -> int:
    if sys.platform != "win32":
        print(json.dumps({"type": "hello", "version": VERSION, "hook": "failed",
                          "detail": "push-to-talk needs Windows"}), flush=True)
        return 1
    return run_windows()


if __name__ == "__main__":
    sys.exit(main())
