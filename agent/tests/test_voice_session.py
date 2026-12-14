"""One push-to-talk utterance, with a fake microphone and a fake engine."""
import threading
import time

import pytest

from lgagent.errors import AgentError, Cancelled
from lgagent.voice.capture import FakeCapture, silence, tone
from lgagent.voice.engines import FakeEngine
from lgagent.voice.session import VoiceParams, VoiceSession


class Events:
    def __init__(self):
        self.items = []

    def __call__(self, kind, **fields):
        self.items.append((kind, fields))

    def kinds(self, kind):
        return [f for k, f in self.items if k == kind]


def run_with_stop_after(session, seconds, vocab=()):
    timer = threading.Timer(seconds, session.stop)
    timer.start()
    try:
        return session.run(list(vocab))
    finally:
        timer.cancel()


def test_happy_path_streams_levels_and_partials_then_returns_the_transcript():
    ev = Events()
    cap = FakeCapture(tone(1.0, db=-20), realtime=True)
    eng = FakeEngine(final="where is the sort button")
    s = VoiceSession(eng, cap, ev, lambda: None)
    out = run_with_stop_after(s, 0.8, ["Figma"])
    assert out["transcript"] == "where is the sort button"
    assert out["reason"] == "ok"
    assert out["speechMs"] >= 250
    assert ev.kinds("started")[0]["sampleRate"] == 16000
    assert len(ev.kinds("level")) >= 15  # ~31 Hz for ~0.8 s
    assert [p["rev"] for p in ev.kinds("partial")] == [1, 2]
    assert eng.vocabulary == ["Figma"]
    assert cap.stopped and s.held_pcm == 0


def test_release_tail_keeps_recording_200ms():
    ev = Events()
    cap = FakeCapture(tone(2.0, db=-20), realtime=True)
    eng = FakeEngine()
    s = VoiceSession(eng, cap, ev, lambda: None)
    t0 = time.monotonic()
    run_with_stop_after(s, 0.4)
    elapsed = time.monotonic() - t0
    assert 0.58 <= elapsed < 0.9
    assert eng.fed >= int(0.55 * 16000 * 2)


def test_silence_is_no_speech_and_engine_is_not_asked_to_finalize():
    ev = Events()
    eng = FakeEngine()
    s = VoiceSession(eng, FakeCapture(silence(1.0), realtime=True), ev, lambda: None)
    out = run_with_stop_after(s, 0.6)
    assert out == {**out, "transcript": "", "reason": "no_speech"}
    assert eng.finished == 0 and eng.aborted == 1


def test_empty_transcript_counts_as_no_speech():
    s = VoiceSession(FakeEngine(final=""), FakeCapture(tone(1.0), realtime=True), Events(), lambda: None)
    assert run_with_stop_after(s, 0.5)["reason"] == "no_speech"


def test_max_length_finalizes_without_a_release():
    s = VoiceSession(FakeEngine(), FakeCapture(tone(3.0), realtime=True), Events(), lambda: None,
                     VoiceParams(max_seconds=0.5))
    out = s.run([])
    assert out["reason"] == "max_length" and out["transcript"]


def test_cancel_closes_the_mic_and_drops_audio():
    flag = {"cancel": False}

    def check():
        if flag["cancel"]:
            raise Cancelled()

    cap = FakeCapture(tone(2.0), realtime=True)
    eng = FakeEngine()
    s = VoiceSession(eng, cap, Events(), check)
    threading.Timer(0.3, lambda: flag.update(cancel=True)).start()
    with pytest.raises(Cancelled):
        s.run([])
    assert cap.stopped and eng.aborted == 1 and s.held_pcm == 0


def test_mic_errors_propagate_before_anything_is_emitted():
    ev = Events()
    cap = FakeCapture(fail=AgentError("mic_denied", "no"))
    with pytest.raises(AgentError) as err:
        VoiceSession(FakeEngine(), cap, ev, lambda: None).run([])
    assert err.value.reason == "mic_denied"
    assert ev.items == []


def test_engine_crash_becomes_stt_failed():
    eng = FakeEngine()
    eng.finish = lambda: (_ for _ in ()).throw(RuntimeError("boom"))
    s = VoiceSession(eng, FakeCapture(tone(1.0), realtime=True), Events(), lambda: None)
    with pytest.raises(AgentError) as err:
        run_with_stop_after(s, 0.4)
    assert err.value.reason == "stt_failed"
