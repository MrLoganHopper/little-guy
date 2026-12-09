"""Spec 1: "Always allow" for one action on one connection."""
import json
import time

import pytest

from lgagent import llm
from lgagent.connections import approval_key
from lgagent.permissions import PermissionStore
from lgagent.server import ConfirmRegistry
from test_connections import FakeMCP, fake_server, make_agent  # noqa: F401  (fake_server is a fixture)
from test_server import send


# ----------------------------------------------------------------------------
# The store
# ----------------------------------------------------------------------------
def test_store_allow_revoke_and_reload(tmp_path):
    path = tmp_path / "permissions.jsonc"
    store = PermissionStore(path)
    assert not store.is_allowed("iMessage", "send_message")
    store.allow("iMessage", "send_message")
    assert store.is_allowed("iMessage", "send_message")
    assert not store.is_allowed("iMessage", "delete_chat")
    assert not store.is_allowed("Notion", "send_message")  # per connection

    again = PermissionStore(path)  # survives a restart
    assert again.is_allowed("iMessage", "send_message")
    assert again.list() == [{"connection": "iMessage", "action": "send_message", "since": again.list()[0]["since"]}]

    assert again.revoke("iMessage", "send_message") is True
    assert again.revoke("iMessage", "send_message") is False
    assert not PermissionStore(path).is_allowed("iMessage", "send_message")


def test_store_counts_plain_approvals(tmp_path):
    store = PermissionStore(tmp_path / "p.jsonc")
    assert store.approvals("Notion", "NOTION_CREATE_PAGE") == 0
    assert store.count_approval("Notion", "NOTION_CREATE_PAGE") == 1
    assert store.count_approval("Notion", "NOTION_CREATE_PAGE") == 2
    assert store.approvals("Notion", "NOTION_CREATE_PAGE") == 2
    assert not store.is_allowed("Notion", "NOTION_CREATE_PAGE")
    assert store.list() == []


def test_store_file_has_comments_and_hand_edits_apply(tmp_path):
    path = tmp_path / "permissions.jsonc"
    store = PermissionStore(path)
    store.allow("iMessage", "send_message")
    text = path.read_text()
    assert text.startswith("// Little Guy")
    assert not (tmp_path / "permissions.jsonc.tmp").exists()  # written atomically

    time.sleep(0.02)
    path.write_text('// edited by hand\n{ "iMessage": { "send_message": { "allowed": false } }, }')
    assert not store.is_allowed("iMessage", "send_message")


def test_store_broken_file_means_ask_for_everything(tmp_path):
    path = tmp_path / "permissions.jsonc"
    path.write_text("{ not json")
    store = PermissionStore(path)
    assert not store.is_allowed("iMessage", "send_message")
    assert store.list() == []


def test_store_without_a_path_saves_nothing():
    store = PermissionStore(None)
    store.allow("iMessage", "send_message")
    assert not store.is_allowed("iMessage", "send_message")


# ----------------------------------------------------------------------------
# What an approval covers
# ----------------------------------------------------------------------------
@pytest.mark.parametrize(
    "tool, args, expected",
    [
        ("send_message", {"to": "Mom"}, "send_message"),
        ("manage_event", {"action": "create"}, "manage_event#create"),
        ("COMPOSIO_MULTI_EXECUTE_TOOL", {"tools": [{"tool_slug": "GMAIL_SEND_EMAIL", "arguments": {}}]},
         "GMAIL_SEND_EMAIL"),
        ("COMPOSIO_MULTI_EXECUTE_TOOL", {"tools": [{"tool_slug": "SLACK_SEND_MESSAGE"}, {"tool_slug": "GMAIL_SEND_EMAIL"}]},
         "GMAIL_SEND_EMAIL+SLACK_SEND_MESSAGE"),
        # never remembered: deletes, money, code, unknown targets
        ("delete_page", {}, None),
        ("COMPOSIO_MULTI_EXECUTE_TOOL", {"tools": [{"tool_slug": "GMAIL_DELETE_MESSAGE"}]}, None),
        ("GMAIL_MOVE_TO_TRASH", {}, None),
        ("pay_invoice", {}, None),
        ("COMPOSIO_REMOTE_WORKBENCH", {"code": "run_composio_tool('GMAIL_SEND_EMAIL', {})"}, None),
        ("COMPOSIO_MULTI_EXECUTE_TOOL", {}, None),
    ],
)
def test_approval_key(tool, args, expected):
    assert approval_key(tool, args) == expected


def test_confirm_reply_carries_remember():
    reg = ConfirmRegistry()
    cid, waiter = reg.open()
    reg.answer(cid, True, remember=True)
    assert waiter.approved and waiter.remember
    cid2, waiter2 = reg.open()
    reg.answer(cid2, False, remember=True)
    assert not waiter2.approved


# ----------------------------------------------------------------------------
# Whole flow with the fake MCP server and a scripted AI
# ----------------------------------------------------------------------------
def wait_confirm(rec, after=0, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        found = [e for e in rec.events if e.get("type") == "confirm"]
        if len(found) > after:
            return found[after]
        time.sleep(0.02)
    raise AssertionError(f"no confirm: {rec.events}")


SEND = {"to": "Mom", "text": "on my way"}


def test_always_allow_skips_the_question_next_time(fake_server, tmp_path, monkeypatch):
    script = [
        llm.Turn("", [llm.ToolCall("1", "school__send_message", SEND)]),
        llm.Turn("Sent."),
        llm.Turn("", [llm.ToolCall("2", "school__send_message", SEND)]),
        llm.Turn("Sent again."),
    ]
    server, rec, chat = make_agent(fake_server, tmp_path, monkeypatch, script)
    send(server, id="q1", type="ask", text="text mom I'm on my way")
    confirm = wait_confirm(rec)
    assert confirm["canRemember"] is True and confirm["action"] == "send_message"
    send(server, type="confirm.reply", confirmId=confirm["confirmId"], approved=True, remember=True)
    rec.wait_terminal("q1")
    saved = json.loads("\n".join(l for l in (tmp_path / "permissions.jsonc").read_text().splitlines()
                                 if not l.startswith("//")))
    assert saved["school"]["send_message"]["allowed"] is True

    send(server, id="q2", type="ask", text="tell her again")
    (reply,) = rec.wait_terminal("q2")
    assert reply["text"] == "Sent again."
    assert len([e for e in rec.events if e.get("type") == "confirm"]) == 1  # not asked twice
    assert FakeMCP.calls == [("send_message", SEND), ("send_message", SEND)]
    assert "Always allow" in chat.seen_results[-1][0].text
    statuses = [e.get("text", "") for e in rec.of("q2") if e.get("type") == "status"]
    assert any("always OK" in t for t in statuses)


def test_plain_allow_suggests_always_allow_after_two(fake_server, tmp_path, monkeypatch):
    script = []
    for i in range(3):
        script += [llm.Turn("", [llm.ToolCall(str(i), "school__send_message", SEND)]), llm.Turn("Sent.")]
    server, rec, _ = make_agent(fake_server, tmp_path, monkeypatch, script)
    for i in range(3):
        send(server, id=f"q{i}", type="ask", text="text mom")
        confirm = wait_confirm(rec, after=i)
        assert confirm["suggestRemember"] is (i == 2)
        send(server, type="confirm.reply", confirmId=confirm["confirmId"], approved=True)
        rec.wait_terminal(f"q{i}")


def test_block_wins_over_a_saved_approval(fake_server, tmp_path, monkeypatch):
    script = [llm.Turn("", [llm.ToolCall("1", "school__send_message", SEND)]), llm.Turn("I can't send that.")]
    server, rec, chat = make_agent(fake_server, tmp_path, monkeypatch, script)
    PermissionStore(tmp_path / "permissions.jsonc").allow("school", "send_message")
    (tmp_path / "connections.jsonc").write_text(
        json.dumps({"servers": {"school": {"url": "${FAKE_URL}", "writes": "block"}}}))
    server.agent.configure({"settings": {"connectionsFile": str(tmp_path / "connections.jsonc"),
                                         "contextFile": str(tmp_path / "context.md")}})
    send(server, id="q", type="ask", text="text mom")
    rec.wait_terminal("q")
    assert FakeMCP.calls == []
    assert chat.seen_results[0][0].is_error and "Blocked" in chat.seen_results[0][0].text
    assert not [e for e in rec.events if e.get("type") == "confirm"]


def test_permissions_list_and_revoke_requests(fake_server, tmp_path, monkeypatch):
    server, rec, _ = make_agent(fake_server, tmp_path, monkeypatch, [])
    PermissionStore(tmp_path / "permissions.jsonc").allow("school", "send_message")
    send(server, id="l", type="permissions.list")
    (listed,) = rec.wait_terminal("l")
    assert [p["action"] for p in listed["permissions"]] == ["send_message"]
    send(server, id="r", type="permissions.revoke", connection="school", action="send_message")
    (revoked,) = rec.wait_terminal("r")
    assert revoked["permissions"] == [] and "ask before" in revoked["text"]
