"""Voice input: hold L to talk, or say "Little Guy" (listen for my name).

VoiceService owns the loaded speech engine, the running session and the
wake-word listener. The agent exposes it as the `voice.listen` request and
the `voice.stop`, `voice.wake` and `voice.followup` notifications
(docs/PROTOCOL.md). Audio never touches the disk.

With "listen for my name" off, the mic is open only during a session. With
it on, the mic stays open (Windows shows the microphone icon) and the last
few seconds are kept in memory only.
"""
from __future__ import annotations

import threading
from typing import Any, Callable

from ..errors import AgentError
from ..protocol import log
from . import levels
from .capture import CaptureSource, HubCapture, MicCapture, MicHub
from .engines import SpeechEngine, create_engine
from .session import VoiceParams, VoiceSession
from .wake import WakeListener, strip_wake

DEFAULT_VOCABULARY = ["Little Guy", "Figma", "Blender", "File Explorer", "Brightspace"]

# Process names Windows reports, as people say them.
APP_NAMES = {
    "explorer.exe": "File Explorer",
    "figma.exe": "Figma",
    "blender.exe": "Blender",
    "winword.exe": "Word",
    "excel.exe": "Excel",
    "powerpnt.exe": "PowerPoint",
    "chrome.exe": "Chrome",
    "msedge.exe": "Edge",
    "code.exe": "VS Code",
    "notepad.exe": "Notepad",
    "ms-teams.exe": "Teams",
    "photoshop.exe": "Photoshop",
}


def app_name(process: str) -> str:
    p = (process or "").lower()
    if p in APP_NAMES:
        return APP_NAMES[p]
    return p[:-4].replace("-", " ").title() if p.endswith(".exe") else ""


class VoiceService:
    def __init__(self, on_status: Callable[[str], None] | None = None) -> None:
        self.engine: SpeechEngine | None = None
        self.status = "off (starting)"
        self.error: AgentError | None = None
        self.capture_factory: Callable[[], CaptureSource] = MicCapture
        self.on_status = on_status
        self._cfg: dict[str, Any] = {}
        self._lock = threading.Lock()
        self._loading = False
        self.sessions: dict[str, VoiceSession] = {}
        # "Listen for my name": one shared mic while it's on (see wake.py).
        self.on_wake: Callable[[dict[str, Any]], None] | None = None
        self.on_wake_status: Callable[[str], None] | None = None
        self.hub = MicHub(lambda: self.capture_factory())
        self.wake = WakeListener(
            self.hub,
            transcribe=self._transcribe,
            engine_ready=lambda: self.engine is not None,
            on_wake=lambda ev: self.on_wake(ev) if self.on_wake else None,
            on_status=lambda st: self.on_wake_status(st) if self.on_wake_status else None,
        )

    # ----- engine lifecycle ---------------------------------------------
    def configure(self, cfg: dict[str, Any]) -> None:
        """Called with voice.recognition from settings. Reloads only when the engine choice changed."""
        keys = ("engine", "model", "finalModel", "language")
        key = {k: cfg.get(k) for k in keys}
        if key == {k: self._cfg.get(k) for k in keys} and (self.engine or self._loading):
            self._cfg = dict(cfg)
            return
        self._cfg = dict(cfg)
        self.warm()

    def use_engine(self, engine: SpeechEngine) -> None:
        """Install a ready engine (tests, or an engine loaded elsewhere)."""
        with self._lock:
            self.engine = engine
            self.error = None
        self.set_status(engine.name)

    def warm(self) -> None:
        """Load the engine on a background thread so the first L press is fast (SPEC D-20)."""
        with self._lock:
            if self._loading:
                return
            self._loading = True
        threading.Thread(target=self._load, name="lg-voice-load", daemon=True).start()

    def _load(self) -> None:
        try:
            engine = create_engine(self._cfg)
            self.set_status(f"off (loading {engine.name})")
            engine.load()
            with self._lock:
                self.engine, self.error = engine, None
            self.set_status(engine.name)
            log(f"voice engine ready: {engine.name}")
        except AgentError as exc:
            with self._lock:
                self.engine, self.error = None, exc
            self.set_status(f"off ({exc.message})")
            log("voice unavailable:", exc.message)
        except Exception as exc:  # noqa: BLE001
            with self._lock:
                self.engine = None
                self.error = AgentError("stt_unavailable", f"The speech model didn't load ({exc}).")
            self.set_status("off (speech model failed to load)")
            log("voice engine failed to load:", exc)
        finally:
            with self._lock:
                self._loading = False

    def set_status(self, status: str) -> None:
        self.status = status
        if self.on_status:
            self.on_status(status)

    @property
    def vocabulary(self) -> list[str]:
        words = self._cfg.get("vocabulary")
        return [str(w) for w in words] if isinstance(words, list) else list(DEFAULT_VOCABULARY)

    # ----- listen for my name ----------------------------------------------
    def configure_wake(self, on: bool, words: list[str] | None = None) -> None:
        """Electron decides (settings, your consent, pauses); this just follows."""
        self.wake.configure(on, words)

    def follow_up(self, seconds: float) -> None:
        """He just answered a spoken question: listen a few seconds for a follow-up, no name needed."""
        self.wake.follow(seconds)

    def _transcribe(self, pcm16: bytes) -> str | None:
        engine = self.engine
        if engine is None:
            return None
        try:
            return engine.transcribe(louder(pcm16))
        except Exception as exc:  # noqa: BLE001
            log("voice: wake check failed:", exc)
            return None

    # ----- sessions -------------------------------------------------------
    def listen(self, request_id: str, emit: Callable[..., None], check: Callable[[], None],
               max_seconds: float = 30.0, extra_vocabulary: list[str] | None = None,
               wake: bool = False, endpoint_ms: int = 1000, wait_ms: int = 6000) -> dict[str, Any]:
        """Push-to-talk (until voice.stop) or, with `wake`, hands-free (until you pause)."""
        shared = False
        with self._lock:
            engine = self.engine
            if self.sessions:
                raise AgentError("voice_busy", "I'm already listening.")
            if engine is None:
                raise self.error or AgentError("stt_unavailable", "My ears are still waking up. Try again in a moment.")
            params = VoiceParams(max_seconds=max(1.0, min(float(max_seconds), 60.0)))
            transform = None
            if wake:
                claimed = self.wake.claim() if self.hub.is_open else None
                if claimed is None and not self.hub.is_open:
                    raise AgentError("stt_unavailable", "I stopped listening for my name.")
                if claimed is None:
                    self.wake.begin_session()  # nothing pending: just stop spotting while we listen
                preroll, bare = claimed if claimed is not None else (b"", True)
                capture: CaptureSource = HubCapture(self.hub, preroll)
                shared = True
                params.endpoint_ms = max(300, int(endpoint_ms))
                params.start_timeout_ms = max(1000, int(wait_ms)) if bare else 3000
                params.count_preroll_speech = not bare
                words = self.wake.words
                transform = (lambda text: strip_wake(text, words))  # noqa: E731
            elif self.hub.is_open:
                self.wake.begin_session()
                capture = HubCapture(self.hub)
                shared = True
            else:
                capture = self.capture_factory()
            session = VoiceSession(engine, capture, emit, check, params, transform=transform)
            self.sessions[request_id] = session
        vocab = self.vocabulary + [w for w in (extra_vocabulary or []) if w and w not in self.vocabulary]
        try:
            return session.run(vocab)
        finally:
            with self._lock:
                self.sessions.pop(request_id, None)
            if shared:
                self.wake.end_session()

    def stop(self, request_id: str) -> None:
        with self._lock:
            session = self.sessions.get(request_id)
        if session is not None:
            session.stop()


def louder(pcm16: bytes, target_peak: float = 0.5, max_gain: float = 20.0) -> bytes:
    """Turn a quiet clip up (headset and laptop mics can be very quiet) before reading it."""
    s = levels.samples(pcm16)
    if not s:
        return pcm16
    peak = max(abs(min(s)), abs(max(s))) / levels.FULL_SCALE
    if peak <= 0:
        return pcm16
    gain = min(max_gain, target_peak / peak)
    if gain <= 1.2:
        return pcm16
    out = levels.array.array("h", (max(-32768, min(32767, int(x * gain))) for x in s))
    if levels.sys.byteorder == "big":
        out.byteswap()
    return out.tobytes()


def download_models(cfg: dict[str, Any] | None = None) -> int:
    """`python -m lgagent.voice --download`: fetch the speech model during setup."""
    try:
        engine = create_engine(cfg or {})
        print(f"Downloading / checking the speech model: {engine.name} ...", flush=True)
        engine.load()
        print("Speech model ready.", flush=True)
        return 0
    except Exception as exc:  # noqa: BLE001
        print(f"Voice setup skipped: {getattr(exc, 'message', exc)}", flush=True)
        return 1
