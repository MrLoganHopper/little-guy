import pytest

from lgagent import matching
from lgagent.platform.base import Element, Rect, WindowInfo
from lgagent.platform.mock import MockAdapter

BIG_WINDOW = WindowInfo(1, "Test", "test.exe", Rect(0, 0, 2000, 2000))


def top(question: str, elements=None, role=None) -> str:
    adapter = MockAdapter(elements=elements) if elements is None else MockAdapter(BIG_WINDOW, elements)
    snap = adapter.snapshot()
    ranked = matching.rank(matching.parse_query(question, role), snap.elements)
    assert ranked, f"nothing matched {question!r}"
    return ranked[0].element.name


@pytest.mark.parametrize(
    "question, expected",
    [
        ("where is the sort button?", "Sort"),
        ("How do I delete this?", "Delete"),
        ("how do i remove a file", "Delete"),
        ("search", "Search Documents"),
        ("where can I search my documents", "Search Documents"),
        ("rename", "Rename"),
        ("click 'See more'", "See more"),
        ("make something new", "New"),
        ("change the view", "View"),
        ("arrange my files", "Sort"),
        ("open downloads", "Downloads"),
    ],
)
def test_finds_expected_control(question, expected):
    assert top(question) == expected


def test_quoted_phrase_wins():
    els = [
        Element("Export", "ButtonControl", Rect(0, 0, 50, 20)),
        Element("Export as...", "MenuItemControl", Rect(0, 30, 50, 50)),
    ]
    assert top('click "Export as"', els) == "Export as..."


def test_role_hint_breaks_ties():
    els = [
        Element("Format", "TextControl", Rect(0, 0, 50, 20)),
        Element("Format", "MenuItemControl", Rect(0, 30, 50, 50)),
    ]
    assert top("format menu", els) == "Format"
    ranked = matching.rank(matching.parse_query("format menu"), els)
    assert ranked[0].element.role == "MenuItemControl"


def test_typo_tolerance():
    els = [Element("Export", "ButtonControl", Rect(0, 0, 50, 20)),
           Element("Import", "ButtonControl", Rect(60, 0, 110, 20))]
    assert top("exprot", els) == "Export"


def test_exact_match_scores_high():
    q = matching.parse_query("New folder")
    s = matching.score(q, Element("New folder", "ButtonControl", Rect(0, 0, 10, 10)))
    assert s >= 0.95


def test_unrelated_scores_low():
    q = matching.parse_query("where is the bold button")
    s = matching.score(q, Element("Downloads", "TreeItemControl", Rect(0, 0, 10, 10)))
    assert s < 0.4


def test_empty_question_has_no_phrase():
    q = matching.parse_query("where is the button?")
    assert q.phrase == ""
    assert "ButtonControl" in q.role_hints
