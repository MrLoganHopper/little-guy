"""Listen for my name: wake Little Guy by saying "Little Guy", "hey", "yo"...

How it decides (specs/v3-voice-interaction/WAKE_WORD.md):

1. A loudness gate finds each stretch of speech that starts after a pause.
2. The accurate speech model (Moonshine, already loaded for push-to-talk)
   reads the first ~2 seconds of that stretch.
3. He wakes only if the stretch *starts* with a wake word, after fillers like
   "um" or "okay": "Little Guy, where's...", "Yo, how do I...", "Hey."
   "Who's that little guy?" or "a little guide" leave him asleep.

After an answer to a spoken question there is a short follow-up window where
any speech counts, so "and how do I undo that?" needs no name.

Audio lives only in memory: the last few seconds in a ring buffer, handed to
the voice session when he wakes, and dropped after. Nothing is written to disk
and nothing is logged about what was said.
"""
from __future__ import annotations

import re
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Callable

from ..errors import AgentError
from ..protocol import log
from . import levels
from .capture import BYTES_PER_FRAME, SAMPLE_RATE, MicHub

DEFAULT_WORDS = ["little guy", "little dude", "dude", "bro", "yo", "hey", "dog"]

# Words that may come before the wake word and still count as talking to him.
FILLERS = {"um", "umm", "uh", "uhh", "er", "oh", "okay", "ok", "so", "well", "alright", "right"}

# How the speech model sometimes writes the wake words. Only used to recognise
# a wake word at the start of what was said, never to change your question.
SOUNDS_LIKE = {
    "hey": {"hay", "hei", "heya"},
    "yo": {"yoh", "yoe"},
    "dude": {"jude", "dood", "dued"},
    "bro": {"bruh", "bra", "broh", "ro"},
    "dog": {"dawg", "dogg"},
    "guy": {"kai", "bye"},  # only ever used inside "little guy"
}


# ----- what counts as talking to him (pure, unit tested) ----------------------
def words_of(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", (text or "").lower().replace("-", " "))


def clean_words(words: list[str]) -> list[str]:
    out = []
    for w in words:
        w = " ".join(words_of(str(w)))
        if w and w not in out:
            out.append(w)
    return out


def _canon(tok: str) -> str:
    tok = tok.strip("'")
    for word, alikes in SOUNDS_LIKE.items():
        if tok in alikes:
            return word
    return tok


def _tok_re(tok: str) -> str:
    return "(?:" + "|".join(re.escape(t) for t in sorted({tok} | SOUNDS_LIKE.get(tok, set()), key=len, reverse=True)) + ")"


@dataclass
class WakeMatch:
    word: str  # the wake word that was used
    rest: str  # what came after it (lowercase words), "" if only the name was said

    @property
    def bare(self) -> bool:
        return not self.rest


def match_wake(text: str, wake_words: list[str]) -> WakeMatch | None:
    """Does this stretch of speech start by calling him? ("Um, hey Little Guy, where is...")"""
    toks = [c for c in (_canon(t) for t in words_of(text)) if c]
    phrases = sorted((w.split() for w in clean_words(wake_words)), key=len, reverse=True)
    i, found = 0, ""
    while i < len(toks):
        hit = next((p for p in phrases if toks[i:i + len(p)] == p), None)
        if hit:
            found = found or " ".join(hit)
            i += len(hit)
            continue
        if toks[i] in FILLERS:
            i += 1
            continue
        # "Hey Little Guy" is often heard as "A little guy" / "Pay little guy".
        if toks[i] in ("a", "hey", "pay", "hay") and i + 1 < len(toks) and toks[i + 1] == "little" \
                and any(p[0] == "little" and toks[i + 1:i + 1 + len(p)] == p for p in phrases):
            i += 1
            continue
        break
    if not found:
        return None
    return WakeMatch(word=found, rest=" ".join(toks[i:]))


def strip_wake(text: str, wake_words: list[str]) -> str:
    """Drop the name (and fillers before it) from the front: "Little Guy, where is it?" -> "Where is it?"."""
    words = clean_words(wake_words)
    if not text or not words or match_wake(text, words) is None:
        return (text or "").strip()
    alts = sorted((r"[\s\-]+".join(_tok_re(t) for t in w.split()) for w in words), key=len, reverse=True)
    lead = r"(?:" + "|".join(sorted(FILLERS | {"a", "pay", "hay"}, key=len, reverse=True)) + r")"
    unit = rf"(?:(?:{'|'.join(alts)})(?!['a-z])|{lead}(?![a-z]))"
    m = re.match(rf"^[\s'\"]*(?:{unit}[\s,.!?;:'\"]*)+", text, flags=re.IGNORECASE)
    if not m:
        return text.strip()
    head = text[: m.end()]
    if not any(re.search(rf"(?i)(?<![a-z]){a}(?![a-z])", head) for a in alts):
        return text.strip()  # only fillers ("Okay, so...") : nothing to strip
    rest = text[m.end():].strip()
    return rest[:1].upper() + rest[1:] if rest else ""


# ----- the decision logic, fed 20 ms blocks (pure, unit tested) ---------------
LISTENING, HANDED, IN_SESSION = "listening", "handed", "in_session"


@dataclass
class _Block:
    start: int  # absolute sample index
    n: int  # samples
    voiced: bool


class WakeCore:
    """Ring buffer + speech-start detection + the check + follow-up window. No threads, no mic.

    feed() takes 20 ms blocks and returns a wake dict when he should wake:
    {"word": "little guy", "bare": False, "follow": False}.
    """

    RING_S = 8.0
    GAP_MS = 350  # this much quiet before speech makes it a new stretch
    END_MS = 350  # this much quiet after speech ends the stretch
    CHECK_S = 2.0  # the check reads at most this much of the start of a stretch
    PRE_S = 0.3  # room sound kept in front of the speech (the model needs some)
    MIN_SPEECH_MS = 120  # shorter blips (a cough, a click) are not checked
    HANDOFF_S = 3.0  # if no session claims the wake within this long, go back to listening
    FOLLOW_ONSET_MS = 300  # follow-up window: this much speech starts a question

    def __init__(self, words: list[str], verify: Callable[[bytes], str | None],
                 sample_rate: int = SAMPLE_RATE) -> None:
        self.words = clean_words(words)
        self.verify = verify
        self.sr = sample_rate
        self.ring = bytearray()
        self.ring_start = 0  # absolute sample index of ring[0]
        self.abs = 0  # absolute sample index just past the newest audio
        self.blocks: deque[_Block] = deque()
        self.gate = levels.VoicedCounter(threshold_db=-62.0, margin_db=9.0)
        self.levels_db: list[float] = []  # since the last report (for the log: how loud is this mic?)
        self.state = LISTENING
        self.quiet_ms = 10_000.0
        self.onset: int | None = None
        self.speech_ms = 0.0
        self.handoff_start = 0
        self.handoff_bare = False
        self.handoff_deadline = 0
        self.follow_until = 0
        self._voiced_run: list[_Block] = []
        self.stats = {"checked": 0, "woke": 0, "rejected": 0, "follow": 0}

    # ----- audio in ---------------------------------------------------------
    def feed(self, block: bytes) -> dict[str, Any] | None:
        n = len(block) // BYTES_PER_FRAME
        if n <= 0:
            return None
        ms = n * 1000 / self.sr
        start = self.abs
        self.abs += n
        self.ring += block
        db = levels.rms_dbfs(block)
        voiced = self.gate.add(db, ms)
        if len(self.levels_db) < 6000:  # ~2 minutes of blocks between reports
            self.levels_db.append(db)
        b = _Block(start, n, voiced)
        self.blocks.append(b)
        self._trim()

        if self.state == HANDED and self.abs >= self.handoff_deadline:
            log("voice: wake not picked up, listening again")
            self._back_to_listening()
        if self.state != LISTENING:
            self._track(b, ms, allow_onset=False)
            return None

        warming_up = self.abs < int(0.6 * self.sr)  # learn the room's noise level first
        wake = None if warming_up else self._follow(b)
        if wake:
            return wake
        self._track(b, ms, allow_onset=not warming_up)
        if self.onset is None:
            return None
        ended = self.quiet_ms >= self.END_MS
        long_enough = self.abs - self.onset >= int(self.CHECK_S * self.sr)
        if not (ended or long_enough):
            return None
        onset, speech_ms = self.onset, self.speech_ms
        self.onset = None
        if speech_ms < self.MIN_SPEECH_MS:
            return None
        return self._check(onset, min(self.abs, onset + int(self.CHECK_S * self.sr)))

    def _track(self, b: _Block, ms: float, allow_onset: bool) -> None:
        if b.voiced:
            if allow_onset and self.onset is None and self.quiet_ms >= self.GAP_MS:
                self.onset = b.start
                self.speech_ms = 0.0
            if self.onset is not None:
                self.speech_ms += ms
            self.quiet_ms = 0.0
        else:
            self.quiet_ms += ms

    def _trim(self) -> None:
        keep_from = self.abs - int(self.RING_S * self.sr)
        if self.state in (HANDED, IN_SESSION) and self.handoff_start:
            keep_from = min(keep_from, self.handoff_start)
        drop = keep_from - self.ring_start
        if drop > 0:
            del self.ring[: drop * BYTES_PER_FRAME]
            self.ring_start = keep_from
            while self.blocks and self.blocks[0].start + self.blocks[0].n <= keep_from:
                self.blocks.popleft()

    def _slice(self, a: int, b: int) -> bytes:
        a = max(a, self.ring_start)
        b = min(b, self.abs)
        return bytes(self.ring[(a - self.ring_start) * BYTES_PER_FRAME:(b - self.ring_start) * BYTES_PER_FRAME])

    # ----- the check --------------------------------------------------------
    def _check(self, onset: int, end: int) -> dict[str, Any] | None:
        self.stats["checked"] += 1
        start = max(self.ring_start, onset - int(self.PRE_S * self.sr))
        clip = self._slice(start, end)
        text = self.verify(clip)
        del clip
        m = match_wake(text or "", self.words)
        if m is None:
            self.stats["rejected"] += 1
            return None
        self.stats["woke"] += 1
        return self._hand_off(start, m.word, m.bare, follow=False)

    def _hand_off(self, start: int, word: str, bare: bool, follow: bool) -> dict[str, Any]:
        self.state = HANDED
        self.handoff_start = start
        self.handoff_bare = bare
        self.handoff_deadline = self.abs + int(self.HANDOFF_S * self.sr)
        self.follow_until = 0
        self._voiced_run = []
        self.onset = None
        log(f'voice: woke ({"follow-up" if follow else repr(word)}{", name only" if bare else ""})')
        return {"word": word, "bare": bare, "follow": follow}

    def report(self) -> str | None:
        """One log line about the mic since the last report (levels and counts only, never words)."""
        if not self.levels_db:
            return None
        lv = sorted(self.levels_db)
        self.levels_db = []
        st = self.stats
        return (f"mic background {lv[len(lv) // 10]:.0f} dB, loudest {lv[-1]:.0f} dB, speech threshold "
                f"{max(self.gate.threshold_db, self.gate.floor + self.gate.margin_db):.0f} dB; "
                f"so far {st['checked']} speech starts checked, {st['woke']} woke me, {st['follow']} follow-ups")

    # ----- follow-up window -------------------------------------------------
    def follow(self, seconds: float) -> None:
        self.follow_until = self.abs + int(max(0.0, seconds) * self.sr)
        self._voiced_run = []

    def _follow(self, b: _Block) -> dict[str, Any] | None:
        if self.abs >= self.follow_until:
            self._voiced_run = []
            return None
        if not b.voiced:
            self._voiced_run = []
            return None
        self._voiced_run.append(b)
        if sum(x.n for x in self._voiced_run) * 1000 / self.sr < self.FOLLOW_ONSET_MS:
            return None
        onset = self._voiced_run[0].start
        self.stats["follow"] += 1
        return self._hand_off(max(self.ring_start, onset - int(self.PRE_S * self.sr)), "", False, follow=True)

    # ----- sessions ---------------------------------------------------------
    def claim(self) -> tuple[bytes, bool] | None:
        """A hands-free session starts: the audio from the start of what was said, and bare-or-not."""
        if self.state != HANDED:
            return None
        self.state = IN_SESSION
        return self._slice(self.handoff_start, self.abs), self.handoff_bare

    def begin_session(self) -> None:
        """Push-to-talk while listening for the name: stand aside."""
        self.state = IN_SESSION
        self.onset = None

    def end_session(self) -> None:
        self._back_to_listening()
        # What was said to him doesn't stay in memory after the session.
        self.ring = bytearray()
        self.ring_start = self.abs
        self.blocks.clear()

    def _back_to_listening(self) -> None:
        self.state = LISTENING
        self.handoff_start = 0
        self.onset = None
        self._voiced_run = []


# ----- other apps using the microphone (Windows) ------------------------------
def mic_users() -> list[str]:
    """Apps other than Python using the microphone right now (a call, a recording).

    Windows records this per app under CapabilityAccessManager: LastUsedTimeStop
    is 0 while the app has the mic open. Returns friendly names, [] elsewhere.
    """
    if sys.platform != "win32":
        return []
    import winreg

    base = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone"
    found: list[str] = []

    def check(key: Any, name: str) -> None:
        try:
            stop = winreg.QueryValueEx(key, "LastUsedTimeStop")[0]
            start = winreg.QueryValueEx(key, "LastUsedTimeStart")[0]
        except OSError:
            return
        if stop == 0 and start:
            found.append(name)

    def children(key: Any) -> list[str]:
        out, i = [], 0
        while True:
            try:
                out.append(winreg.EnumKey(key, i))
            except OSError:
                return out
            i += 1

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, base) as root:
            for name in children(root):
                with winreg.OpenKey(root, name) as sub:
                    if name == "NonPackaged":
                        for exe in children(sub):
                            with winreg.OpenKey(sub, exe) as k:
                                check(k, exe)
                    else:
                        check(sub, name)
    except OSError:
        return []
    names = []
    for n in found:
        if "python" in n.lower():
            continue  # Little Guy itself
        short = n.split("#")[-1] if "#" in n else n.split("_")[0].split(".")[-1]
        names.append(short[:-4] if short.lower().endswith(".exe") else short)
    return names


# ----- the background listener ------------------------------------------------
class WakeListener:
    """Keeps the mic open while "listen for my name" is on and runs WakeCore on it."""

    MIC_CHECK_S = 2.0
    REPORT_FIRST_S = 15.0  # first mic report soon after turning on, then every REPORT_EVERY_S
    REPORT_EVERY_S = 60.0

    def __init__(self, hub: MicHub, transcribe: Callable[[bytes], str | None],
                 engine_ready: Callable[[], bool],
                 on_wake: Callable[[dict[str, Any]], None],
                 on_status: Callable[[str], None],
                 mic_users: Callable[[], list[str]] = mic_users) -> None:
        self.hub = hub
        self.transcribe = transcribe
        self.engine_ready = engine_ready
        self.on_wake = on_wake
        self.on_status = on_status
        self.mic_users = mic_users
        self.on = False
        self.words: list[str] = list(DEFAULT_WORDS)
        self.core: WakeCore | None = None
        self.status = "off"
        self._lock = threading.Lock()
        self._wakeup = threading.Event()
        self._thread: threading.Thread | None = None
        self._quit = False
        self._busy_with: list[str] = []
        self._next_mic_check = 0.0
        self._failed_until = 0.0
        self._follow_pending: float | None = None
        self._report_at = 0.0

    # ----- control (any thread) ---------------------------------------------
    def configure(self, on: bool, words: list[str] | None = None) -> None:
        words = clean_words(words or DEFAULT_WORDS)
        with self._lock:
            changed = words != self.words
            self.on = bool(on)
            self.words = words
            if changed:
                self.core = None  # rebuilt with the new words
            self._failed_until = 0.0
        if self.on and self._thread is None:
            self._thread = threading.Thread(target=self._run, name="lg-wake", daemon=True)
            self._thread.start()
        self._wakeup.set()

    def follow(self, seconds: float) -> None:
        with self._lock:
            if self.core is not None and self.hub.is_open:
                self.core.follow(seconds)

    def claim(self) -> tuple[bytes, bool] | None:
        with self._lock:
            return self.core.claim() if self.core is not None else None

    def begin_session(self) -> None:
        with self._lock:
            if self.core is not None:
                self.core.begin_session()

    def end_session(self) -> None:
        with self._lock:
            if self.core is not None:
                self.core.end_session()
        self._wakeup.set()

    def in_session(self) -> bool:
        with self._lock:
            return self.core is not None and self.core.state != LISTENING

    def stop(self) -> None:
        self._quit = True
        self._wakeup.set()

    # ----- the thread -------------------------------------------------------
    def _set_status(self, status: str) -> None:
        if status != self.status:
            self.status = status
            log("voice: listen for my name:", status)
            self.on_status(status)

    def _desired(self) -> tuple[bool, str]:
        if not self.on:
            return False, "off"
        if not self.engine_ready():
            return False, "off (the speech engine isn't ready)"
        now = time.monotonic()
        if now >= self._next_mic_check:
            self._next_mic_check = now + self.MIC_CHECK_S
            try:
                self._busy_with = self.mic_users()
            except Exception:  # noqa: BLE001
                self._busy_with = []
        if self._busy_with:
            return False, f"paused ({', '.join(self._busy_with[:2])} is using the microphone)"
        if now < self._failed_until:
            return False, self.status
        return True, "on"

    def _run(self) -> None:
        q = None
        while not self._quit:
            want, why = self._desired()
            if want and q is None:
                try:
                    with self._lock:
                        if self.core is None:
                            self.core = WakeCore(self.words, self.transcribe)
                    self.hub.open()
                    q = self.hub.subscribe()
                    self._report_at = time.monotonic() + self.REPORT_FIRST_S
                    self._set_status("on: " + ", ".join(f'"{w}"' for w in self.words))
                except AgentError as exc:
                    self._failed_until = time.monotonic() + 10
                    self._set_status(f"off ({exc.message})")
                except Exception as exc:  # noqa: BLE001
                    self._failed_until = time.monotonic() + 30
                    self._set_status(f"off (couldn't start: {exc})")
            elif not want and q is not None and not self.in_session():
                self.hub.unsubscribe(q)
                q = None
                self.hub.close()
                with self._lock:
                    if self.core is not None:
                        self.core.end_session()  # forget the ring buffer
                self._set_status(why)
            elif not want and q is None:
                self._set_status(why)
            if q is None:
                self._wakeup.wait(0.5)
                self._wakeup.clear()
                continue
            try:
                block = q.get(timeout=0.1)
            except Exception:  # noqa: BLE001 - queue.Empty
                continue
            with self._lock:
                core = self.core
                wake = core.feed(block) if core is not None else None
                if core is not None and time.monotonic() >= self._report_at:
                    self._report_at = time.monotonic() + self.REPORT_EVERY_S
                    line = core.report()
                    if line:
                        log("voice:", line)
            if wake:
                try:
                    self.on_wake(wake)
                except Exception as exc:  # noqa: BLE001
                    log("voice: wake callback failed:", exc)
        if q is not None:
            self.hub.unsubscribe(q)
        self.hub.close()
