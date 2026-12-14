"""voice.listen over the real request loop: exactly one terminal reply, cancel, busy."""
import json
import time

from lgagent.voice.capture import FakeCapture, silence, tone
from lgagent.voice.engines import FakeEngine

from test_server import make

TERMINAL = {"result", "error", "cancelled"}


def setup_voice(server, pcm, engine=None):
    agent = server.agent
    agent.voice.use_engine(engine or FakeEngine(final="where is the sort button"))
    agent.voice.capture_factory = lambda: FakeCapture(pcm, realtime=True)
    return agent


def send(server, msg):
    server.handle_line(json.dumps(msg))


def terminal(rec, rid, timeout=5.0):
    return rec.wait_terminal(rid, timeout)


def test_listen_stop_result():
    server, rec = make()
    setup_voice(server, tone(2.0, db=-20))
    send(server, {"id": "v1", "type": "voice.listen", "maxSeconds": 30, "app": "figma.exe"})
    time.sleep(0.7)
    send(server, {"type": "voice.stop", "target": "v1"})
    done = terminal(rec, "v1")
    assert len(done) == 1 and done[0]["type"] == "result"
    assert done[0]["transcript"] == "where is the sort button" and done[0]["reason"] == "ok"
    kinds = [e.get("event") for e in rec.of("v1") if e["type"] == "voice"]
    assert kinds[0] == "started" and "level" in kinds and "partial" in kinds
    assert "Figma" in server.agent.voice.engine.vocabulary
    server.shutdown()


def test_cancel_gives_exactly_one_cancelled():
    server, rec = make()
    setup_voice(server, tone(2.0))
    send(server, {"id": "v2", "type": "voice.listen"})
    time.sleep(0.3)
    send(server, {"type": "cancel", "target": "v2"})
    time.sleep(0.3)
    done = [e for e in rec.of("v2") if e["type"] in TERMINAL]
    assert [e["type"] for e in done] == ["cancelled"]
    # Nothing is sent for the request after it ended.
    later = len(rec.of("v2"))
    time.sleep(0.2)
    assert len(rec.of("v2")) == later
    server.shutdown()


def test_silence_reports_no_speech():
    server, rec = make()
    setup_voice(server, silence(1.0))
    send(server, {"id": "v3", "type": "voice.listen"})
    time.sleep(0.5)
    send(server, {"type": "voice.stop", "target": "v3"})
    done = terminal(rec, "v3")
    assert done[0]["reason"] == "no_speech" and done[0]["transcript"] == ""
    server.shutdown()


def test_second_session_is_busy():
    server, rec = make()
    setup_voice(server, tone(2.0))
    send(server, {"id": "v4", "type": "voice.listen"})
    time.sleep(0.2)
    send(server, {"id": "v5", "type": "voice.listen"})
    busy = terminal(rec, "v5")
    assert busy[0]["type"] == "error" and busy[0]["reason"] == "voice_busy"
    send(server, {"type": "cancel", "target": "v4"})
    server.shutdown()


def test_no_engine_is_stt_unavailable_and_stop_for_unknown_target_is_ignored():
    server, rec = make()
    send(server, {"type": "voice.stop", "target": "nope"})
    send(server, {"id": "v6", "type": "voice.listen"})
    done = terminal(rec, "v6")
    assert done[0]["type"] == "error" and done[0]["reason"] == "stt_unavailable"
    server.shutdown()


def test_ready_announces_voice_status():
    server, rec = make()
    server.announce_ready()
    ready = [e for e in rec.events if e.get("type") == "ready"]
    assert ready and "voice" in ready[0]
    server.shutdown()
