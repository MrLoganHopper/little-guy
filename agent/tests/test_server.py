"""Protocol behaviour: every request ends exactly once, cancellation works."""
import json
import threading
import time

from lgagent.app import build_server
from lgagent.platform.mock import MockAdapter
from lgagent.server import Server

TERMINAL = {"result", "error", "cancelled"}


class Recorder:
    def __init__(self):
        self.events = []
        self.lock = threading.Lock()

    def __call__(self, msg):
        with self.lock:
            self.events.append(msg)

    def wait_terminal(self, rid, timeout=5.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            with self.lock:
                done = [e for e in self.events if e.get("id") == rid and e.get("type") in TERMINAL]
            if done:
                return done
            time.sleep(0.01)
        raise AssertionError(f"no terminal reply for {rid}: {self.events}")

    def of(self, rid):
        with self.lock:
            return [e for e in self.events if e.get("id") == rid]


def make(adapter=None):
    rec = Recorder()
    server = build_server(adapter=adapter or MockAdapter(), send=rec)
    return server, rec


def send(server, **msg):
    server.handle_line(json.dumps(msg))


def test_ready_message():
    server, rec = make()
    server.announce_ready()
    ready = rec.events[0]
    assert ready["type"] == "ready"
    assert ready["adapter"] == "mock"
    assert "ai" in ready


def test_ask_points_with_physical_units():
    server, rec = make()
    send(server, id="r1", type="ask", text="where is the sort button")
    (result,) = rec.wait_terminal("r1")
    assert result["type"] == "result"
    assert result["action"] == "point_at"
    assert result["target"]["units"] == "physical_px"
    assert result["target"]["label"] == "Sort"
    assert result["target"]["bounds"] == {"x": 430, "y": 140, "width": 70, "height": 32}
    states = [e["state"] for e in rec.of("r1") if e["type"] == "status"]
    assert states[0] == "searching"


def test_not_found_is_an_error_not_a_hang():
    server, rec = make()
    send(server, id="r2", type="ask", text="where is the quantum flux capacitor")
    (reply,) = rec.wait_terminal("r2")
    assert reply["type"] == "error"
    assert reply["reason"] == "not_found"


def test_no_window():
    server, rec = make(MockAdapter(window=None))
    send(server, id="r3", type="ask", text="sort")
    (reply,) = rec.wait_terminal("r3")
    assert reply["reason"] == "no_window"


def test_unknown_type():
    server, rec = make()
    send(server, id="r4", type="teleport")
    (reply,) = rec.wait_terminal("r4")
    assert reply["type"] == "error" and reply["reason"] == "unknown_type"


def test_handler_crash_still_replies():
    rec = Recorder()

    def boom(msg, ctx):
        raise RuntimeError("kaboom")

    server = Server({"boom": boom}, send=rec)
    send(server, id="r5", type="boom")
    (reply,) = rec.wait_terminal("r5")
    assert reply["type"] == "error" and reply["reason"] == "internal"


def test_cancel_while_working_gives_exactly_one_terminal():
    rec = Recorder()
    gate = threading.Event()

    def slow(msg, ctx):
        ctx.status("thinking")
        gate.wait(2)
        ctx.check()
        return {"action": "none"}

    server = Server({"slow": slow}, send=rec)
    send(server, id="r6", type="slow")
    time.sleep(0.05)
    send(server, type="cancel", target="r6")
    gate.set()
    time.sleep(0.1)
    terminals = [e for e in rec.of("r6") if e["type"] in TERMINAL]
    assert terminals == [{"id": "r6", "type": "cancelled"}]


def test_cancel_is_processed_while_another_request_blocks():
    """A slow request must not stop the reader from handling cancel."""
    rec = Recorder()
    release = threading.Event()

    def stuck(msg, ctx):
        release.wait(3)
        return {"action": "none"}

    server = Server({"stuck": stuck}, send=rec, max_workers=1)
    send(server, id="a", type="stuck")
    send(server, type="cancel", target="a")
    (reply,) = rec.wait_terminal("a", timeout=1)
    assert reply["type"] == "cancelled"
    release.set()


def test_garbage_input_is_ignored():
    server, rec = make()
    server.handle_line("this is not json")
    server.handle_line("[1,2,3]")
    send(server, type="ask", text="no id")  # no id -> ignored
    send(server, id="ok", type="ping")
    (reply,) = rec.wait_terminal("ok")
    assert reply["pong"] is True


def test_debug_cursor():
    server, rec = make(MockAdapter(cursor=(500, 300)))
    send(server, id="c", type="debug.cursor")
    (reply,) = rec.wait_terminal("c")
    b = reply["target"]["bounds"]
    assert (b["x"] + b["width"] // 2, b["y"] + b["height"] // 2) == (500, 300)


def test_configure_notification_has_no_reply():
    server, rec = make()
    send(server, type="configure", settings={"matching": {"confidentScore": 0.9}})
    time.sleep(0.05)
    # voice_status (speech engine loaded / unavailable) is a broadcast, not a reply to configure.
    assert [e for e in rec.events if e.get("type") != "voice_status"] == []
    assert server.agent.settings.get("matching", "confidentScore") == 0.9
