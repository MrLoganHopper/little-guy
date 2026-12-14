"""Loudness math for 16-bit mono PCM (pure, unit tested).

Levels are dBFS: 0 is the loudest a sample can be, -120 is silence.
"""
from __future__ import annotations

import array
import math
import sys
from collections import deque

FULL_SCALE = 32768.0
SILENCE_DB = -120.0


def samples(pcm: bytes) -> array.array:
    """Signed 16-bit little-endian samples from raw bytes (a trailing odd byte is ignored)."""
    out = array.array("h")
    out.frombytes(pcm[: len(pcm) // 2 * 2])
    if sys.byteorder == "big":
        out.byteswap()
    return out


def to_float(pcm: bytes) -> list[float]:
    """Samples scaled to -1.0..1.0, which is what the speech engines want."""
    return [s / FULL_SCALE for s in samples(pcm)]


def rms_dbfs(pcm: bytes) -> float:
    s = samples(pcm)
    if not s:
        return SILENCE_DB
    mean_square = sum(x * x for x in s) / len(s)
    if mean_square <= 0:
        return SILENCE_DB
    return max(SILENCE_DB, 10.0 * math.log10(mean_square / (FULL_SCALE * FULL_SCALE)))


def peak_dbfs(pcm: bytes) -> float:
    s = samples(pcm)
    if not s:
        return SILENCE_DB
    peak = max(abs(min(s)), abs(max(s)))
    if peak <= 0:
        return SILENCE_DB
    return max(SILENCE_DB, 20.0 * math.log10(peak / FULL_SCALE))


class VoicedCounter:
    """Counts how much of the audio sounds like speech.

    A window counts as voiced when it is louder than both an absolute
    threshold and the room's noise floor (the 10th percentile of the last
    ~2 s of windows, clamped to -85..-40 dBFS) by a margin. The absolute
    threshold is low (-58 dBFS) because headset and laptop mics can be quiet;
    the noise-floor margin is what keeps fans and hiss out. Used for the
    "I didn't catch that" rule: too little voiced audio means no speech.
    """

    def __init__(self, threshold_db: float = -58.0, margin_db: float = 9.0, history: int = 62,
                 floor_start: float = -70.0) -> None:
        self.threshold_db = threshold_db
        self.margin_db = margin_db
        self.floor = floor_start
        self._recent: deque[float] = deque(maxlen=history)
        self.voiced_ms = 0.0

    def add(self, db: float, window_ms: float) -> bool:
        self._recent.append(db)
        if len(self._recent) >= 8:
            ordered = sorted(self._recent)
            self.floor = min(-40.0, max(-85.0, ordered[len(ordered) // 10]))
        voiced = db > self.threshold_db and db > self.floor + self.margin_db
        if voiced:
            self.voiced_ms += window_ms
        return voiced
