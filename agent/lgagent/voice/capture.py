"""Microphone capture for push-to-talk.

The microphone is opened only while a voice session runs (SPEC FR-P1) and
the audio lives only in memory (FR-P2). The PortAudio callback does nothing
but copy bytes into a queue; all processing happens on the session thread.
"""
from __future__ import annotations

import math
import queue
import threading
import time
from typing import Callable, Iterable, Protocol

from ..errors import AgentError

SAMPLE_RATE = 16000
BLOCK_FRAMES = 320  # 20 ms at 16 kHz
BYTES_PER_FRAME = 2  # mono int16


class CaptureSource(Protocol):
    sample_rate: int

    def start(self) -> None: ...
    def read(self, timeout: float) -> bytes | None: ...
    def stop(self) -> None: ...


def mic_error(exc: BaseException) -> AgentError:
    """Turn a PortAudio failure into a reason Electron knows how to explain."""
    text = str(exc)
    low = text.lower()
    if "no default input" in low or "invalid device" in low or "no input" in low or "-9996" in text:
        return AgentError("mic_not_found", "I can't find a microphone.")
    if "unavailable" in low or "busy" in low or "-9985" in text:
        return AgentError("mic_busy", "Another app is using the microphone.")
    if "access" in low or "denied" in low or "-9999" in text or "unanticipated host error" in low:
        return AgentError("mic_denied", "Windows isn't letting me use the microphone.")
    return AgentError("mic_busy", f"I couldn't open the microphone ({text}).")


class MicCapture:
    """The default input device via sounddevice (PortAudio), 16 kHz mono int16."""

    def __init__(self, sample_rate: int = SAMPLE_RATE, block_frames: int = BLOCK_FRAMES) -> None:
        self.sample_rate = sample_rate
        self.block_frames = block_frames
        self._queue: queue.SimpleQueue[bytes] = queue.SimpleQueue()
        self._stream = None

    def start(self) -> None:
        try:
            import sounddevice as sd  # imported lazily: optional dependency
        except Exception as exc:  # noqa: BLE001
            raise AgentError("stt_unavailable", "Voice needs the sounddevice package. Run setup.bat.") from exc
        try:
            sd.query_devices(kind="input")
        except Exception as exc:  # noqa: BLE001
            raise AgentError("mic_not_found", "I can't find a microphone.") from exc

        def callback(indata, _frames, _time, _status) -> None:  # PortAudio thread: copy only
            self._queue.put(bytes(indata))

        try:
            self._stream = sd.RawInputStream(samplerate=self.sample_rate, channels=1, dtype="int16",
                                             blocksize=self.block_frames, callback=callback)
            self._stream.start()
        except Exception as exc:  # noqa: BLE001
            self._stream = None
            raise mic_error(exc) from exc

    def read(self, timeout: float) -> bytes | None:
        try:
            return self._queue.get(timeout=timeout)
        except queue.Empty:
            return None

    def stop(self) -> None:
        stream, self._stream = self._stream, None
        if stream is not None:
            try:
                stream.stop()
                stream.close()
            except Exception:  # noqa: BLE001 - closing must never fail a session
                pass
        # Drop anything still queued: audio never outlives the session.
        while True:
            try:
                self._queue.get_nowait()
            except queue.Empty:
                break


def tone(seconds: float, freq: float = 220.0, db: float = -20.0, sample_rate: int = SAMPLE_RATE) -> bytes:
    """A sine wave as PCM bytes (tests and the bench tool)."""
    amp = 32767 * (10 ** (db / 20))
    n = int(seconds * sample_rate)
    out = bytearray()
    for i in range(n):
        v = int(amp * math.sin(2 * math.pi * freq * i / sample_rate))
        out += v.to_bytes(2, "little", signed=True)
    return bytes(out)


def silence(seconds: float, sample_rate: int = SAMPLE_RATE) -> bytes:
    return bytes(int(seconds * sample_rate) * BYTES_PER_FRAME)


class FakeCapture:
    """Plays PCM from memory in 20 ms blocks. `realtime` paces it like a real mic.

    After the scripted audio runs out it keeps producing silence, like a
    microphone in a quiet room.
    """

    def __init__(self, pcm: bytes | Iterable[bytes] = b"", realtime: bool = False,
                 sample_rate: int = SAMPLE_RATE, fail: AgentError | None = None) -> None:
        self.sample_rate = sample_rate
        data = pcm if isinstance(pcm, (bytes, bytearray)) else b"".join(pcm)
        step = BLOCK_FRAMES * BYTES_PER_FRAME
        self._blocks = [bytes(data[i:i + step]) for i in range(0, len(data), step)]
        self._realtime = realtime
        self._fail = fail
        self.started = False
        self.stopped = False
        self._next_at = 0.0

    def start(self) -> None:
        if self._fail:
            raise self._fail
        self.started = True
        self._next_at = time.monotonic()

    def read(self, timeout: float) -> bytes | None:
        if self.stopped:
            return None
        if self._realtime:
            wait = self._next_at - time.monotonic()
            if wait > timeout:
                time.sleep(timeout)
                return None
            if wait > 0:
                time.sleep(wait)
            self._next_at += BLOCK_FRAMES / self.sample_rate
        if self._blocks:
            return self._blocks.pop(0)
        return bytes(BLOCK_FRAMES * BYTES_PER_FRAME)

    def stop(self) -> None:
        self.stopped = True
        self._blocks = []


class MicHub:
    """One open microphone shared by the wake-word listener and voice sessions.

    Used only while "listen for my name" is on. A reader thread copies each
    20 ms block to every subscriber's queue. Closing the hub closes the mic
    and drops every queued block (audio never outlives it, FR-P2).
    """

    def __init__(self, factory: Callable[[], CaptureSource] = MicCapture) -> None:
        self.factory = factory
        self.sample_rate = SAMPLE_RATE
        self._capture: CaptureSource | None = None
        self._subs: list[queue.SimpleQueue[bytes]] = []
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._running = threading.Event()

    @property
    def is_open(self) -> bool:
        return self._running.is_set()

    def open(self) -> None:
        if self.is_open:
            return
        capture = self.factory()
        capture.start()  # raises mic_* AgentErrors
        self._capture = capture
        self.sample_rate = capture.sample_rate
        self._running.set()
        self._thread = threading.Thread(target=self._pump, name="lg-mic-hub", daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._running.clear()
        thread, self._thread = self._thread, None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1.0)
        capture, self._capture = self._capture, None
        if capture is not None:
            capture.stop()
        with self._lock:
            subs = list(self._subs)
        for q in subs:
            _drain(q)

    def subscribe(self) -> queue.SimpleQueue[bytes]:
        q: queue.SimpleQueue[bytes] = queue.SimpleQueue()
        with self._lock:
            self._subs.append(q)
        return q

    def unsubscribe(self, q: queue.SimpleQueue[bytes]) -> None:
        with self._lock:
            if q in self._subs:
                self._subs.remove(q)
        _drain(q)

    def _pump(self) -> None:
        while self._running.is_set():
            capture = self._capture
            if capture is None:
                break
            block = capture.read(0.1)
            if not block:
                continue
            with self._lock:
                subs = list(self._subs)
            for q in subs:
                q.put(block)


def _drain(q: queue.SimpleQueue[bytes]) -> None:
    while True:
        try:
            q.get_nowait()
        except queue.Empty:
            break


class HubCapture:
    """A voice session's view of the shared mic: optional earlier audio, then live blocks.

    `preroll` is audio the wake listener already heard (from the start of
    "Little Guy, where is..."), so nothing said before the panel opened is lost.
    `live` turns True once the preroll has been read.
    """

    def __init__(self, hub: MicHub, preroll: bytes = b"") -> None:
        self.hub = hub
        self.sample_rate = hub.sample_rate
        step = BLOCK_FRAMES * BYTES_PER_FRAME
        self._pre = [bytes(preroll[i:i + step]) for i in range(0, len(preroll), step)]
        self._q: queue.SimpleQueue[bytes] | None = None

    @property
    def live(self) -> bool:
        return not self._pre

    def start(self) -> None:
        if not self.hub.is_open:
            raise AgentError("mic_busy", "The microphone closed.")
        self._q = self.hub.subscribe()

    def read(self, timeout: float) -> bytes | None:
        if self._pre:
            return self._pre.pop(0)
        if self._q is None:
            return None
        try:
            return self._q.get(timeout=timeout)
        except queue.Empty:
            return None

    def stop(self) -> None:
        self._pre = []
        q, self._q = self._q, None
        if q is not None:
            self.hub.unsubscribe(q)
