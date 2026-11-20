import json
from pathlib import Path

from lgagent import jsonc
from lgagent.ai import AIClient, image_box_to_screen, parse_json_reply, scale_for
from lgagent.app import build_server
from lgagent.platform.base import Element, Rect
from lgagent.platform.mock import MockAdapter
from test_server import Recorder, send

ROOT = Path(__file__).resolve().parents[2]
TUTORIALS = ROOT / "customize" / "tutorials"


def test_jsonc_comments_and_trailing_commas():
    text = """{
      // a comment
      "url": "http://not-a-comment.com", /* block */
      "list": [1, 2, 3,],
    }"""
    assert jsonc.loads(text) == {"url": "http://not-a-comment.com", "list": [1, 2, 3]}


def test_all_shipped_tutorials_load():
    server = build_server(adapter=MockAdapter(), send=lambda m: None)
    server.agent.configure({"settings": {"tutorialsDir": str(TUTORIALS)}})
    assert server.agent.tutorials.errors == {}
    assert len(server.agent.tutorials.items) >= 2


def write_tutorial(tmp_path, steps):
    (tmp_path / "t.jsonc").write_text(json.dumps({"id": "t", "title": "Test", "steps": steps}))
    return str(tmp_path)


def run_tutorial(tmp_path, steps, mode="live-with-fallback"):
    rec = Recorder()
    server = build_server(adapter=MockAdapter(), send=rec)
    server.agent.configure({"settings": {"tutorialsDir": write_tutorial(tmp_path, steps), "tutorialMode": mode}})
    replies = []
    send(server, id="s0", type="tutorial.start", tutorial="t")
    replies.append(rec.wait_terminal("s0")[0])
    for i in range(1, len(steps) + 1):
        send(server, id=f"s{i}", type="tutorial.next")
        replies.append(rec.wait_terminal(f"s{i}")[0])
    return replies


def test_tutorial_live_scripted_and_fallback(tmp_path):
    steps = [
        {"say": "Hi there"},
        {"say": "Click Sort", "find": "Sort"},
        {"say": "Window fraction", "at": {"x": 0.5, "y": 0.5}},
        {"say": "Missing but has fallback", "find": "Warp drive", "fallback": {"at": {"x": 0, "y": 0}}},
        {"say": "Missing, no fallback", "find": "Warp drive"},
    ]
    r = run_tutorial(tmp_path, steps)
    assert r[0]["action"] == "say" and r[0]["tutorial"]["index"] == 0
    assert r[1]["target"]["label"] == "Sort" and r[1]["instruction"] == "Click Sort"
    # Mock window is 100..1400 x 80..900 -> centre 750, 490; default size 40x40
    assert r[2]["target"]["bounds"] == {"x": 730, "y": 470, "width": 40, "height": 40}
    assert r[3]["target"]["source"] == "scripted"
    assert r[4]["action"] == "say" and r[4]["missing"] is True
    assert r[4]["tutorial"]["isLast"] is True
    assert r[5]["tutorial"]["finished"] is True


def test_scripted_mode_prefers_coordinates(tmp_path):
    steps = [{"say": "x", "find": "Sort", "screen": {"x": 1, "y": 2, "width": 3, "height": 4}}]
    r = run_tutorial(tmp_path, steps, mode="scripted")
    assert r[0]["target"]["bounds"] == {"x": 1, "y": 2, "width": 3, "height": 4}


def test_next_without_tutorial_errors():
    rec = Recorder()
    server = build_server(adapter=MockAdapter(), send=rec)
    send(server, id="n", type="tutorial.next")
    assert rec.wait_terminal("n")[0]["reason"] == "no_tutorial"


def test_parse_json_reply_tolerates_prose():
    assert parse_json_reply('Sure! {"index": 2, "instruction": "Click it"} hope that helps') == {
        "index": 2, "instruction": "Click it"}
    assert parse_json_reply("nope") is None


def test_vision_coordinates_map_back_to_screen():
    scale = scale_for(3136, 1000, 1568)
    assert scale == 0.5
    rect = image_box_to_screen([100, 50, 140, 70], scale, Rect(1000, 200, 4136, 1200))
    assert rect == Rect(1200, 300, 1280, 340)


def test_interpret_visual_mark_and_box():
    marks = [Element("Add", "ButtonControl", Rect(10, 10, 30, 30))]
    hit = AIClient.interpret_visual({"mark": 0, "instruction": "go"}, 1.0, Rect(0, 0, 100, 100), marks)
    assert hit.rect == marks[0].rect and hit.label == "Add"
    hit = AIClient.interpret_visual({"box": [5, 5, 15, 25], "label": "Cube"}, 1.0, Rect(100, 100, 200, 200), marks)
    assert hit.rect == Rect(105, 105, 115, 125)
    assert AIClient.interpret_visual({"found": False}, 1.0, Rect(0, 0, 1, 1), marks) is None
    assert AIClient.interpret_visual({"mark": 9}, 1.0, Rect(0, 0, 1, 1), marks) is None
