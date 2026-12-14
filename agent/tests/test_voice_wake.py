"""Listen for my name: what counts as talking to him, the wake logic, and a hands-free session."""
import threading
import time

import pytest

from lgagent.voice import VoiceService
from lgagent.voice.capture import FakeCapture, HubCapture, MicHub, silence, tone
from lgagent.voice.engines import FakeEngine
from lgagent.voice.session import VoiceParams, VoiceSession
from lgagent.voice.wake import DEFAULT_WORDS, HANDED, IN_SESSION, LISTENING, WakeCore, match_wake, strip_wake

W = DEFAULT_WORDS
SR = 16000
BLOCK = 640  # 20 ms of int16 mono


# ----- what counts as talking to him -------------------------------------------
@pytest.mark.parametrize("text, word, rest", [
    ("Little Guy, where is the search box?", "little guy", "where is the search box"),
    ("Hey Little Guy.", "hey", ""),
    ("Um, little guy, what does this do?", "little guy", "what does this do"),
    ("Yo, how do I undo?", "yo", "how do i undo"),
    ("Dude.", "dude", ""),
    ("Bro where's my downloads", "bro", "where's my downloads"),
    ("Okay dog, what is this?", "dog", "what is this"),
    ("Little dude, help", "little dude", "help"),
    ("Pay little guy", "little guy", ""),  # "hey" misheard
    ("Little Jude, how do I make a new folder?", "little dude", "how do i make a new folder"),  # sound-alike
    ("'Yo, where are my downloads?'", "yo", "where are my downloads"),
])
def test_wakes_when_speech_starts_with_a_wake_word(text, word, rest):
    m = match_wake(text, W)
    assert m is not None and m.word == word and m.rest == rest
    assert m.bare == (rest == "")


@pytest.mark.parametrize("text", [
    "Who's that little guy in the corner?",
    "The little guys on the team are great.",
    "Can you send me a little guide?",
    "A dog is barking outside.",
    "So how do I undo that?",
    "",
    "my dude",
    "Kai, come here.",  # "guy" sound-alikes only count inside "little guy"
    "Little by little it gets easier.",
])
def test_stays_asleep_when_the_name_is_not_at_the_start(text):
    assert match_wake(text, W) is None


def test_custom_word_list_replaces_the_defaults():
    assert match_wake("Hey, where is it?", ["little guy"]) is None
    assert match_wake("Little guy where is it", ["Little Guy"]).word == "little guy"


@pytest.mark.parametrize("heard, question", [
    ("Little Guy, where is the search box?", "Where is the search box?"),
    ("Hey, little guy, where is it", "Where is it"),
    ("Yo. How do I undo?", "How do I undo?"),
    ("Hey Little Guy.", ""),
    ("Who's that little guy?", "Who's that little guy?"),  # not a wake: unchanged
    ("Okay, so how do I undo that?", "Okay, so how do I undo that?"),  # fillers only: unchanged
    ("Little-guy where's Figma", "Where's Figma"),
])
def test_strip_wake_leaves_just_the_question(heard, question):
    assert strip_wake(heard, W) == question


# ----- the wake logic, block by block -------------------------------------------
def blocks(pcm):
    return [pcm[i:i + BLOCK] for i in range(0, len(pcm), BLOCK)]


def make_core(said):
    heard = []

    def verify(clip):
        heard.append(len(clip) // 2)
        return said(len(heard)) if callable(said) else said

    return WakeCore(W, verify), heard


def feed_all(core, pcm):
    out = []
    for b in blocks(pcm):
        w = core.feed(b)
        if w:
            out.append((core.abs, w))
    return out


def test_start_of_each_stretch_is_checked_then_handed_to_the_session():
    core, heard = make_core("Little Guy, where is the search box?")
    wakes = feed_all(core, silence(1.0) + tone(1.0, db=-20) + silence(1.0))
    assert len(wakes) == 1 and len(heard) == 1
    at, ev = wakes[0]
    assert ev == {"word": "little guy", "bare": False, "follow": False}
    assert at <= int((2.0 + WakeCore.END_MS / 1000 + 0.05) * SR)  # checked as soon as the stretch ended
    assert core.state == HANDED
    # The clip it read starts in the quiet just before the speech (room sound included).
    assert int((1.0 + WakeCore.PRE_S) * SR) - 400 <= heard[0] <= int((1.0 + WakeCore.PRE_S + 0.4) * SR)
    preroll, bare = core.claim()
    assert not bare and core.state == IN_SESSION
    start = core.abs - len(preroll) // 2
    assert abs(start - int((1.0 - WakeCore.PRE_S) * SR)) <= BLOCK
    core.end_session()
    assert core.state == LISTENING and len(core.ring) == 0  # nothing said to him stays in memory


def test_long_speech_is_checked_after_two_seconds_not_at_the_end():
    core, heard = make_core("Little Guy, where is the thing that")
    wakes = feed_all(core, silence(1.0) + tone(5.0, db=-20))
    assert wakes and wakes[0][0] <= int((1.0 + WakeCore.CHECK_S + 0.05) * SR)
    assert abs(heard[0] - int((WakeCore.CHECK_S + WakeCore.PRE_S) * SR)) <= BLOCK


def test_mentions_and_sound_alikes_are_rejected():
    core, heard = make_core("Who's that little guy in the corner?")
    assert feed_all(core, silence(1.0) + tone(1.5, db=-20) + silence(1.0)) == []
    assert core.state == LISTENING and core.stats["rejected"] == 1


def test_one_check_per_stretch_and_a_pause_starts_a_new_one():
    core, heard = make_core("we were talking about lunch")
    short_pause = silence(0.2)  # shorter than GAP_MS: same stretch
    feed_all(core, silence(1.0) + tone(0.8, db=-20) + short_pause + tone(0.6, db=-20) + silence(0.6)
             + tone(0.8, db=-20) + silence(1.0))
    assert len(heard) == 2


def test_coughs_and_clicks_are_not_checked():
    core, heard = make_core("Little Guy")
    feed_all(core, silence(1.0) + tone(0.06, db=-20) + silence(1.0))
    assert heard == []


def test_name_only_is_bare_and_unclaimed_wakes_expire():
    core, _ = make_core("Hey Little Guy.")
    wakes = feed_all(core, silence(1.0) + tone(0.6, db=-20) + silence(0.8))
    assert wakes and wakes[0][1]["bare"] is True
    feed_all(core, silence(WakeCore.HANDOFF_S + 0.2))  # Electron never opened a session
    assert core.state == LISTENING


def test_follow_up_window_wakes_on_speech_without_the_name():
    core, heard = make_core("and how do I undo that")
    feed_all(core, silence(0.5))
    core.follow(3.0)
    wakes = feed_all(core, silence(0.5) + tone(1.0, db=-20))
    assert wakes and wakes[0][1] == {"word": "", "bare": False, "follow": True}
    assert heard == []  # no name check needed
    pre, bare = core.claim()
    assert not bare and len(pre) // 2 >= int(0.5 * SR)  # starts just before the speech


def test_follow_up_window_closes():
    core, heard = make_core("nothing")
    core.follow(1.0)
    assert feed_all(core, silence(1.2) + tone(1.0, db=-20) + silence(1.0)) == []
    assert len(heard) == 1  # back to normal checks


def test_push_to_talk_while_listening_stands_aside():
    core, heard = make_core("Little Guy")
    core.begin_session()
    assert feed_all(core, silence(0.5) + tone(1.0, db=-20) + silence(1.0)) == []
    assert heard == []
    core.end_session()
    assert core.state == LISTENING


def test_ring_buffer_is_bounded():
    core, _ = make_core("x")
    feed_all(core, silence(WakeCore.RING_S + 3))
    assert len(core.ring) // 2 <= int(WakeCore.RING_S * SR) + BLOCK


# ----- a hands-free session -------------------------------------------------------
class Events:
    def __init__(self):
        self.items = []

    def __call__(self, kind, **fields):
        self.items.append((kind, fields))


def test_hands_free_session_stops_itself_after_a_pause_and_drops_the_name():
    hub = MicHub(lambda: FakeCapture(silence(0.3) + tone(0.8, db=-20) + silence(3.0), realtime=True))
    hub.open()
    try:
        cap = HubCapture(hub, preroll=silence(0.3) + tone(0.6, db=-20))  # "Little Guy, where..." already heard
        eng = FakeEngine(final="Little Guy, where is the sort button?")
        p = VoiceParams(endpoint_ms=600, start_timeout_ms=3000, count_preroll_speech=True)
        s = VoiceSession(eng, cap, Events(), lambda: None, p, transform=lambda t: strip_wake(t, W))
        t0 = time.monotonic()
        out = s.run([])
        took = time.monotonic() - t0
    finally:
        hub.close()
    assert out["transcript"] == "Where is the sort button?" and out["reason"] == "ok"
    assert took < 2.5  # ended on its own after the pause: no key release
    assert s.held_pcm == 0


def test_name_only_then_silence_gives_up_quietly():
    hub = MicHub(lambda: FakeCapture(silence(5.0), realtime=True))
    hub.open()
    try:
        cap = HubCapture(hub, preroll=silence(0.3) + tone(0.6, db=-20))  # just "Little Guy"
        eng = FakeEngine(final="Little Guy.")
        p = VoiceParams(endpoint_ms=600, start_timeout_ms=800, count_preroll_speech=False)
        out = VoiceSession(eng, cap, Events(), lambda: None, p, transform=lambda t: strip_wake(t, W)).run([])
    finally:
        hub.close()
    assert out["transcript"] == "" and out["reason"] == "no_speech"


def test_partials_hide_the_name_too():
    ev = Events()
    hub = MicHub(lambda: FakeCapture(tone(1.0, db=-20) + silence(2.0), realtime=True))
    hub.open()
    try:
        eng = FakeEngine(final="little guy where is it", partials=[("little", " guy"), ("little guy", " where")])
        p = VoiceParams(endpoint_ms=500, start_timeout_ms=3000)
        VoiceSession(eng, HubCapture(hub), ev, lambda: None, p, transform=lambda t: strip_wake(t, W)).run([])
    finally:
        hub.close()
    parts = [(f["stable"], f["tail"]) for k, f in ev.items if k == "partial"]
    assert parts == [("", ""), ("", "Where")]


# ----- the service: listener thread, hub and session together ----------------------
class VerifyingEngine(FakeEngine):
    def __init__(self, said, **kw):
        super().__init__(**kw)
        self.said = said

    def transcribe(self, pcm16):
        return self.said


def test_service_wakes_and_runs_a_hands_free_session_on_the_shared_mic():
    speech = silence(0.6) + tone(1.2, db=-20) + silence(4.0)
    svc = VoiceService()
    svc.capture_factory = lambda: FakeCapture(speech, realtime=True)
    svc.use_engine(VerifyingEngine("Little Guy, where is the sort button?", final="Little Guy, where is the sort button?"))
    svc.wake.mic_users = lambda: []
    wakes, statuses = [], []
    svc.on_wake = wakes.append
    svc.on_wake_status = statuses.append
    svc.configure_wake(True, W)
    try:
        deadline = time.monotonic() + 5
        while not wakes and time.monotonic() < deadline:
            time.sleep(0.02)
        assert wakes and wakes[0]["word"] == "little guy"
        out = svc.listen("r1", Events(), lambda: None, wake=True, endpoint_ms=500)
        assert out["transcript"] == "Where is the sort button?"
        assert svc.wake.core.state == LISTENING
    finally:
        svc.configure_wake(False)
        deadline = time.monotonic() + 3
        while (svc.hub.is_open or statuses[-1] != "off") and time.monotonic() < deadline:
            time.sleep(0.02)
        svc.wake.stop()
    assert not svc.hub.is_open  # turning it off closes the microphone
    assert statuses[0].startswith("on:") and statuses[-1] == "off"


def test_another_app_using_the_mic_pauses_listening():
    svc = VoiceService()
    svc.capture_factory = lambda: FakeCapture(silence(10), realtime=True)
    svc.use_engine(VerifyingEngine("x"))
    svc.wake.mic_users = lambda: ["Zoom"]
    statuses = []
    svc.on_wake_status = statuses.append
    svc.configure_wake(True, W)
    try:
        deadline = time.monotonic() + 3
        while not statuses and time.monotonic() < deadline:
            time.sleep(0.02)
    finally:
        svc.wake.stop()
    assert statuses and statuses[0] == "paused (Zoom is using the microphone)"
    assert not svc.hub.is_open


def test_push_to_talk_shares_the_open_mic():
    svc = VoiceService()
    svc.capture_factory = lambda: FakeCapture(tone(2.0, db=-20), realtime=True)
    svc.use_engine(VerifyingEngine("x", final="where is it"))
    svc.wake.mic_users = lambda: []
    svc.configure_wake(True, W)
    try:
        deadline = time.monotonic() + 3
        while not svc.hub.is_open and time.monotonic() < deadline:
            time.sleep(0.02)
        t = threading.Timer(0.5, lambda: svc.stop("r2"))
        t.start()
        out = svc.listen("r2", Events(), lambda: None)
        t.cancel()
        assert out["transcript"] == "where is it"
        assert svc.wake.core.state == LISTENING
    finally:
        svc.wake.stop()


def noisy(pcm, noise_db=-75.0, seed=0):
    """Add steady hiss at noise_db (a quiet room through a quiet mic)."""
    import random
    from lgagent.voice import levels as lv
    rnd = random.Random(seed)
    amp = 32768 * (10 ** (noise_db / 20)) * 1.7
    s = lv.samples(pcm)
    out = lv.array.array("h", (max(-32768, min(32767, int(x + rnd.uniform(-amp, amp)))) for x in s))
    return out.tobytes()


def test_a_quiet_headset_mic_still_counts_as_speech():
    core, heard = make_core("Little Guy, where is it?")
    wakes = feed_all(core, noisy(silence(2.0) + tone(1.0, db=-50) + silence(1.0)))
    assert len(heard) == 1 and wakes
    line = core.report()
    assert "speech starts checked" in line and "woke me" in line


def test_steady_background_noise_is_not_speech():
    core, heard = make_core("Little Guy")
    feed_all(core, noisy(silence(6.0), noise_db=-48))  # a loud fan
    assert heard == []


def test_quiet_clips_are_turned_up_before_the_check():
    from lgagent.voice import levels as lv, louder
    quiet = tone(0.5, db=-45)
    assert lv.peak_dbfs(louder(quiet)) > -20
    assert louder(tone(0.5, db=-3)) == tone(0.5, db=-3)  # loud enough: unchanged
