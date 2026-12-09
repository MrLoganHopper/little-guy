"""Drawing on screen, whiteboard diagrams and circle-to-ask."""
import json

from lgagent import drawing, llm
from lgagent.app import build_server
from lgagent.drawing import focus_elements, narration, parse_focus, resolve_screen, sanitize_board
from lgagent.platform.base import Rect
from lgagent.platform.mock import MockAdapter
from lgagent.server import RequestContext
from test_connections import FakeChat
from test_server import Recorder, send


def plain_agent():
    server = build_server(adapter=MockAdapter(), send=lambda m: None)
    return server.agent


def ctx():
    return RequestContext("t", lambda m: None)


def test_marks_resolve_to_real_controls_from_one_snapshot():
    agent = plain_agent()
    args = {
        "title": "The toolbar",
        "steps": [
            {"say": "This sorts your files.", "marks": [{"type": "circle", "target": "Sort", "color": "red"}]},
            {"say": "Cut then paste.", "marks": [
                {"type": "arrow", "target": "Paste", "from": "Cut", "text": "then"},
                {"type": "number", "target": "Cut", "text": "1"},
                {"type": "box", "target": "Warp drive"},
            ]},
            {"say": "Your files live here.", "marks": [{"type": "highlight", "area": {"x": 0.2, "y": 0.2, "w": 0.6, "h": 0.5}}]},
        ],
    }
    result = resolve_screen(args, agent.locator, ctx(), agent.settings)
    d = result.drawing
    assert d["mode"] == "screen" and d["units"] == "physical_px"
    assert result.marks == 4 and result.dropped == ["Warp drive"]
    circle = d["beats"][0]["marks"][0]
    assert circle == {"id": "m1", "kind": "circle", "rect": {"x": 430, "y": 140, "width": 70, "height": 32},
                      "color": "red"}
    arrow = d["beats"][1]["marks"][0]
    assert arrow["rect"]["x"] == 272 and arrow["from"]["x"] == 200 and arrow["text"] == "then"
    # Window is 100..1400 x 80..900 (1300 x 820)
    assert d["beats"][2]["marks"][0]["rect"] == {"x": 360, "y": 244, "width": 780, "height": 410}
    assert narration(d) == "This sorts your files. Cut then paste. Your files live here."
    assert "Warp drive" in result.summary()


def test_nothing_found_means_no_drawing():
    agent = plain_agent()
    result = resolve_screen({"steps": [{"say": "x", "marks": [{"type": "circle", "target": "Warp drive"}]}]},
                            agent.locator, ctx(), agent.settings)
    assert result.drawing is None and "nothing was drawn" in result.summary()


def test_board_is_capped_and_cleaned():
    board = sanitize_board({
        "title": "Git",
        "layout": "sideways",
        "steps": [
            {"say": "Code.", "nodes": [{"id": "a", "text": "Your code", "shape": "blob"}, {"id": "a", "text": "dupe"}]},
            {"say": "Commit.", "nodes": [{"id": "b", "text": "Commit", "x": 3, "y": -1}],
             "edges": [{"from": "a", "to": "b", "label": "git commit"}, {"from": "a", "to": "zzz"}, {"from": "b", "to": "b"}]},
            "junk",
            {"say": "Many.", "nodes": [{"id": f"n{i}", "text": "x" * 200} for i in range(30)]},
        ],
    })
    assert board["layout"] == "flow-right"
    assert board["beats"][0]["nodes"] == [{"id": "a", "text": "Your code"}]
    assert board["beats"][1]["nodes"][0] == {"id": "b", "text": "Commit", "x": 1.0, "y": 0.0}
    assert board["beats"][1]["edges"] == [{"from": "a", "to": "b", "label": "git commit"}]
    total = sum(len(b["nodes"]) for b in board["beats"])
    assert total == 16 and all(len(n["text"]) <= 60 for b in board["beats"] for n in b["nodes"])
    assert sanitize_board({"steps": [{"say": "hi"}]}) is None


def test_focus_area_finds_controls_inside():
    snap = MockAdapter().snapshot()
    inside = focus_elements(snap, Rect(190, 130, 320, 180))
    assert [e.name for e in inside] == ["Cut", "Copy", "Paste"]
    assert parse_focus({"bounds": {"x": 1, "y": 2, "width": 3, "height": 4}}) == Rect(1, 2, 4, 6)
    assert parse_focus({"x": 1, "y": 2, "width": 0, "height": 4}) is None
    assert parse_focus("nope") is None


def ai_agent(tmp_path, monkeypatch, script):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")
    (tmp_path / "connections.jsonc").write_text(json.dumps({"servers": {}}))
    chat = FakeChat(script)
    monkeypatch.setattr(llm, "new_chat", lambda settings, max_tokens=1200: chat)
    rec = Recorder()
    server = build_server(adapter=MockAdapter(), send=rec)
    server.agent.configure({"settings": {"connectionsFile": str(tmp_path / "connections.jsonc")}})
    return server, rec, chat


def test_assistant_draws_on_screen(tmp_path, monkeypatch):
    script = [llm.Turn("", [llm.ToolCall("1", "draw_on_screen", {
        "title": "Toolbar", "steps": [{"say": "That's Sort.", "marks": [{"type": "circle", "target": "Sort"}]}]})])]
    server, rec, chat = ai_agent(tmp_path, monkeypatch, script)
    send(server, id="q", type="ask", text="what do these buttons do?")
    (reply,) = rec.wait_terminal("q")
    assert reply["action"] == "draw" and reply["drawing"]["beats"][0]["marks"][0]["kind"] == "circle"
    assert reply["text"] == "That's Sort."
    assert "draw_on_screen" in chat.tool_names and "draw_diagram" in chat.tool_names
    assert "drew 1 mark" in chat.pending[0].text


def test_failed_drawing_lets_the_ai_answer_in_words(tmp_path, monkeypatch):
    script = [
        llm.Turn("", [llm.ToolCall("1", "draw_on_screen", {
            "title": "x", "steps": [{"say": "Here.", "marks": [{"type": "circle", "target": "Warp drive"}]}]})]),
        llm.Turn("It's in the menu at the top."),
    ]
    server, rec, chat = ai_agent(tmp_path, monkeypatch, script)
    monkeypatch.setattr(drawing, "AI_LOOKUPS", 0)  # the fake chat only knows this conversation
    send(server, id="q", type="ask", text="show me the warp drive")
    (reply,) = rec.wait_terminal("q")
    assert reply["action"] == "say" and reply["text"] == "It's in the menu at the top."
    assert chat.seen_results[0][0].is_error


def test_assistant_sketches_a_diagram(tmp_path, monkeypatch):
    script = [llm.Turn("", [llm.ToolCall("1", "draw_diagram", {
        "title": "Git", "layout": "flow-right", "steps": [
            {"say": "You write code.", "nodes": [{"id": "c", "text": "Code"}]},
            {"say": "Commit saves it.", "nodes": [{"id": "m", "text": "Commit"}], "edges": [{"from": "c", "to": "m"}]},
        ]})])]
    server, rec, chat = ai_agent(tmp_path, monkeypatch, script)
    send(server, id="q", type="ask", text="explain git to me")
    (reply,) = rec.wait_terminal("q")
    assert reply["action"] == "draw" and reply["drawing"]["mode"] == "board"
    assert len(reply["drawing"]["beats"]) == 2


def test_drawing_can_be_turned_off(tmp_path, monkeypatch):
    server, rec, chat = ai_agent(tmp_path, monkeypatch, [llm.Turn("Words only.")])
    server.agent.settings.update({"assistant": {"drawing": False}})
    send(server, id="q", type="ask", text="explain git to me")
    rec.wait_terminal("q")
    assert "draw_diagram" not in chat.tool_names


def test_circle_to_ask_sends_the_area_and_skips_the_fast_path(tmp_path, monkeypatch):
    server, rec, chat = ai_agent(tmp_path, monkeypatch, [llm.Turn("Those are Cut, Copy and Paste.")])
    # "Sort" alone would normally take the no-AI fast path and just point.
    send(server, id="q", type="ask", text="Sort", focus={"bounds": {"x": 190, "y": 130, "width": 130, "height": 50}})
    (reply,) = rec.wait_terminal("q")
    assert reply["action"] == "say"
    q = chat.questions[0]
    assert "[Circled area]" in q and "Button: Copy" in q and "Sort" not in q.split("[Circled area]")[1]


def test_circle_to_ask_without_ai_lists_what_is_inside():
    rec = Recorder()
    server = build_server(adapter=MockAdapter(), send=rec)
    send(server, id="q", type="ask", text="what's this?", focus={"bounds": {"x": 190, "y": 130, "width": 130, "height": 50}})
    (reply,) = rec.wait_terminal("q")
    assert "Cut, Copy, Paste" in reply["text"]
