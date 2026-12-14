"""One push-to-talk utterance: open the mic, stream levels and live text,
stop on release (plus a short tail), finalize, close the mic.

Runs on a server worker thread inside the `voice.listen` request. Emits
non-terminal events through `emit(kind, **fields)` and returns the terminal
payload. See specs/v3-voice-interaction/STATE_MACHINE.md section 4.
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

from ..errors import AgentError
from . import levels
from .capture import BYTES_PER_FRAME, CaptureSource
from .engines import SpeechEngine

Emit = Callable[..., None]


@dataclass
class VoiceParams:
    level_ms: int = 32  # how often a loudness reading is sent (~31 Hz)
    feed_ms: int = 100  # how much audio the engine gets at a time
    tail_ms: int = 200  # keep recording this long after the key is released
    min_speech_ms: int = 250  # less voiced audio than this counts as "no speech"
    max_seconds: float = 30.0  # hard cap on one utterance
    read_timeout: float = 0.05
    # Hands-free (woken by name): no key to let go of, so stop after a pause.
    endpoint_ms: int = 0  # 0 = off (push-to-talk). Else: this much quiet after speech ends the utterance
    start_timeout_ms: int = 0  # hands-free: give up if no speech starts within this long
    count_preroll_speech: bool = True  # False when only the name was said ("Little Guy" ... "Yes?")


class VoiceSession:
    def __init__(self, engine: SpeechEngine, capture: CaptureSource, emit: Emit, check: Callable[[], None],
                 params: VoiceParams | None = None, clock: Callable[[], float] = time.monotonic,
                 transform: Callable[[str], str] | None = None) -> None:
        self.engine = engine
        self.capture = capture
        self.emit = emit
        self.check = check
        self.p = params or VoiceParams()
        self.clock = clock
        self._stop = threading.Event()
        self.voiced = levels.VoicedCounter()
        self.rev = 0
        self._level_buf = bytearray()
        self._feed_buf = bytearray()
        self.held_pcm = 0  # bytes still referenced by this session (tests assert 0 at the end)
        self.transform = transform  # e.g. drop "Little Guy," from the front of what was heard
        self.had_speech = False
        self.quiet_ms = 0.0
        self.live_ms = 0.0

    def stop(self) -> None:
        """The user let go of the key: record the tail, then finalize."""
        self._stop.set()

    # ------------------------------------------------------------------
    def run(self, vocabulary: list[str]) -> dict[str, Any]:
        rate = self.capture.sample_rate
        level_bytes = int(rate * self.p.level_ms / 1000) * BYTES_PER_FRAME
        feed_bytes = int(rate * self.p.feed_ms / 1000) * BYTES_PER_FRAME
        started_at = self.clock()
        engine_live = False
        reason = "ok"
        try:
            self.capture.start()  # raises mic_* AgentErrors
            self.engine.begin(vocabulary)
            engine_live = True
            self.emit("started", sampleRate=rate, engine=self.engine.name, streaming=bool(self.engine.streaming),
                      cloud=bool(getattr(self.engine, "cloud", False)))
            tail_until: float | None = None
            while True:
                self.check()  # raises Cancelled
                now = self.clock()
                if tail_until is None and self._stop.is_set():
                    tail_until = now + self.p.tail_ms / 1000
                if tail_until is not None and now >= tail_until:
                    break
                if tail_until is None and now - started_at >= self.p.max_seconds:
                    reason = "max_length"
                    break
                if tail_until is None and self.p.endpoint_ms:
                    if self.had_speech and self.quiet_ms >= self.p.endpoint_ms:
                        self._stop.set()  # a pause after speaking: same as letting go of the key
                        continue
                    if not self.had_speech and self.p.start_timeout_ms and self.live_ms >= self.p.start_timeout_ms:
                        reason = "no_speech"
                        break
                block = self.capture.read(self.p.read_timeout)
                if block:
                    self._take(block, level_bytes, feed_bytes)
        except BaseException:
            self.capture.stop()
            if engine_live:
                self.engine.abort()
            self._drop()
            raise
        self.capture.stop()  # the microphone is closed before any decoding

        try:
            if self._feed_buf:
                self.engine.feed(bytes(self._feed_buf))
            self._drop()
            speech_ms = int(self.voiced.voiced_ms)
            if speech_ms < self.p.min_speech_ms or (reason == "no_speech" and not self.had_speech):
                self.engine.abort()
                return self._result("", "no_speech", speech_ms, started_at)
            self.check()
            try:
                text = self.engine.finish().strip()
            except AgentError:
                raise
            except Exception as exc:  # noqa: BLE001
                raise AgentError("stt_failed", f"My ears glitched ({exc}).") from exc
            if self.transform:
                text = self.transform(text)
            return self._result(text, reason if text else "no_speech", speech_ms, started_at)
        except BaseException:
            self.engine.abort()
            self._drop()
            raise

    # ------------------------------------------------------------------
    def _take(self, block: bytes, level_bytes: int, feed_bytes: int) -> None:
        self._level_buf += block
        self._feed_buf += block
        self.held_pcm = len(self._level_buf) + len(self._feed_buf)
        while len(self._level_buf) >= level_bytes:
            window = bytes(self._level_buf[:level_bytes])
            del self._level_buf[:level_bytes]
            rms = levels.rms_dbfs(window)
            voiced = self.voiced.add(rms, self.p.level_ms)
            live = bool(getattr(self.capture, "live", True))
            if live:
                self.live_ms += self.p.level_ms
            if voiced and (live or self.p.count_preroll_speech):
                self.had_speech = True
                self.quiet_ms = 0.0
            elif self.had_speech:
                self.quiet_ms += self.p.level_ms
            self.emit("level", rms=round(rms, 1), peak=round(levels.peak_dbfs(window), 1))
        if len(self._feed_buf) >= feed_bytes:
            self.engine.feed(bytes(self._feed_buf))
            self._feed_buf = bytearray()
            update = self.engine.partial()
            if update:
                self.rev += 1
                stable, tail = update
                if self.transform:
                    stable, tail = _transform_partial(self.transform, stable, tail)
                self.emit("partial", stable=stable, tail=tail, rev=self.rev)
        self.held_pcm = len(self._level_buf) + len(self._feed_buf)

    def _drop(self) -> None:
        self._level_buf = bytearray()
        self._feed_buf = bytearray()
        self.held_pcm = 0

    def _result(self, text: str, reason: str, speech_ms: int, started_at: float) -> dict[str, Any]:
        return {
            "action": "none",
            "transcript": text,
            "reason": reason,
            "speechMs": speech_ms,
            "elapsedMs": int((self.clock() - started_at) * 1000),
            "engine": self.engine.name,
        }


def _transform_partial(fn: Callable[[str], str], stable: str, tail: str) -> tuple[str, str]:
    """Apply `fn` to live text (stable words + the last, still-changing word)."""
    whole = fn(f"{stable}{tail}".strip())
    t = tail.strip()
    if t and len(whole) >= len(t) and whole.lower().endswith(t.lower()):
        head = whole[: len(whole) - len(t)].rstrip()
        last = whole[len(whole) - len(t):]
        return head, (" " + last) if head else last
    return whole, ""
