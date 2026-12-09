"""Spec 3: day summaries and updates come back grouped by source."""
from lgagent.assistant import Assistant
from lgagent.connections import ConnectionManager
from lgagent.platform.mock import MockAdapter
from lgagent.settings import Settings


def make(per_source=None):
    settings = Settings()
    if per_source is not None:
        settings.update({"assistant": {"summaryItemsPerSource": per_source}})
    return Assistant(settings, locator=None, connections=ConnectionManager(), adapter=MockAdapter())


def test_prompt_has_the_summary_rules():
    prompt = make().system_prompt("Figma - Untitled")
    assert "Summary rules" in prompt
    assert "Never stop at the calendar" in prompt
    assert "Messages and email are always separate" in prompt
    assert "At most 3 items per group" in prompt
    assert "+N more" in prompt
    # the 6-line limit no longer squeezes summaries into one paragraph
    assert "summaries follow the summary rules instead" in prompt


def test_items_per_source_is_a_setting():
    assert "At most 5 items per group" in make(5).system_prompt("")
    assert "At most 1 item per group" in make(0).system_prompt("")  # never below 1
