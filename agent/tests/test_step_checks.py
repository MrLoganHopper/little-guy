"""Spec 5: a lesson step moves on only after its check passes."""
import json

import pytest

from lgagent.ai import AIClient, StepCheck
from lgagent.tutorials import Step, parse_check
from test_server import make, send

TUTORIAL = {
    "id": "checked",
    "title": "Checked lesson",
    "steps": [
        {"say": "Open the Sort menu.", "find": "Sort", "check": {"expect": "Sort is on screen", "visible": "Sort"}},
        {"say": "Pick Image in the Fill menu.", "find": "View",
         "check": {"expect": "The Fill type shows Image", "visible": "Image"}},
        {"say": "Just talking, nothing to check."},
    ],
}


def test_parse_check():
    assert parse_check(None) is None
    assert parse_check({}) is None
    assert parse_check("Fill shows Image") == {"expect": "Fill shows Image"}
    assert parse_check({"visible": "Image"}) == {"expect": "Image is on screen", "visible": "Image"}
    assert parse_check({"expect": "x", "visible": "y"}) == {"expect": "x", "visible": "y"}
    step = Step.from_dict({"say": "hi", "check": {"expect": "done"}})
    assert step.check == {"expect": "done"}
    assert Step.from_dict({"say": "hi"}).check is None


def test_interpret_check():
    assert AIClient.interpret_check(None).done is None
    assert AIClient.interpret_check({"done": None}).done is None
    assert AIClient.interpret_check({"done": True, "hint": "ignored"}) == StepCheck(True, "")
    assert AIClient.interpret_check({"done": False, "hint": "Pick Image."}) == StepCheck(False, "Pick Image.")


@pytest.fixture
def lesson(tmp_path):
    (tmp_path / "checked.jsonc").write_text(json.dumps(TUTORIAL))
    server, rec = make()
    server.agent.configure({"settings": {"tutorialsDir": str(tmp_path)}})
    send(server, id="start", type="tutorial.start", tutorial="checked")
    (first,) = rec.wait_terminal("start")
    assert first["tutorial"]["hasCheck"] is True
    return server, rec


def verify(server, rec, rid):
    send(server, id=rid, type="tutorial.verify")
    (reply,) = rec.wait_terminal(rid)
    assert reply["type"] == "result", reply
    return reply


def go_to_step_two(server, rec):
    send(server, id="n", type="tutorial.next")
    rec.wait_terminal("n")


def test_visible_label_passes_with_accessibility(lesson):
    server, rec = lesson
    reply = verify(server, rec, "v")
    assert reply["verified"] is True and reply["how"] == "accessibility"


def test_without_ai_an_unconfirmed_step_passes(lesson):
    server, rec = lesson
    go_to_step_two(server, rec)  # "Image" isn't in the mock window
    reply = verify(server, rec, "v")
    assert reply["verified"] is True and reply["how"] == "skipped"


def test_step_without_a_check_is_skipped(lesson):
    server, rec = lesson
    go_to_step_two(server, rec)
    go_to_step_two(server, rec)  # third step
    reply = verify(server, rec, "v")
    assert reply["verified"] is True and reply["how"] == "skipped"
    assert reply["tutorial"]["hasCheck"] is False


def with_vision(monkeypatch, server, result):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")
    calls = []

    def fake_verify(self, image, app, say, expect, timeout=10.0):
        calls.append((say, expect, timeout))
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(AIClient, "verify_step", fake_verify)
    return calls


def test_vision_says_not_done_and_gives_a_hint(lesson, monkeypatch):
    server, rec = lesson
    go_to_step_two(server, rec)
    calls = with_vision(monkeypatch, server, StepCheck(False, "The fill is still Solid. Open the dropdown first."))
    reply = verify(server, rec, "v1")
    assert reply["verified"] is False and reply["how"] == "vision"
    assert reply["hint"] == "The fill is still Solid. Open the dropdown first."
    assert calls == [("Pick Image in the Fill menu.", "The Fill type shows Image", 10.0)]
    # Second failure on the same step: tell them about Skip check.
    reply = verify(server, rec, "v2")
    assert reply["verified"] is False and reply["hint"].endswith("press Skip check.")


def test_vision_done_passes(lesson, monkeypatch):
    server, rec = lesson
    go_to_step_two(server, rec)
    with_vision(monkeypatch, server, StepCheck(True))
    assert verify(server, rec, "v")["verified"] is True


@pytest.mark.parametrize("result, how", [(StepCheck(None), "unsure"), (TimeoutError("slow"), "timeout")])
def test_a_check_that_cant_decide_never_traps_the_lesson(lesson, monkeypatch, result, how):
    server, rec = lesson
    go_to_step_two(server, rec)
    with_vision(monkeypatch, server, result)
    reply = verify(server, rec, "v")
    assert reply["verified"] is True and reply["how"] == how


def test_ai_planned_lessons_keep_their_checks(tmp_path):
    server, rec = make()
    agent = server.agent
    steps = [{"say": "Click Sort.", "label": "Sort", "check": {"expect": "The sort menu is open", "visible": "Name"}},
             {"say": "Done!"}]

    class Ctx:
        def check(self):
            pass

        def status(self, *a, **k):
            pass

    result = agent.start_lesson("Sort files", steps, Ctx())
    assert result["tutorial"]["hasCheck"] is True
    assert agent.session.tutorial.steps[0].check == {"expect": "The sort menu is open", "visible": "Name"}
    assert agent.session.tutorial.steps[1].check is None


def test_verify_outside_a_lesson_is_an_error():
    server, rec = make()
    send(server, id="v", type="tutorial.verify")
    (reply,) = rec.wait_terminal("v")
    assert reply["type"] == "error" and reply["reason"] == "no_tutorial"
