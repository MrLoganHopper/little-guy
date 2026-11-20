"""Sign in with ChatGPT, end to end against a fake OpenAI (auth + API)."""
import base64
import hashlib
import json
import urllib.error
import threading
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from lgagent import chatgpt_auth, llm
from lgagent.errors import AgentError
from lgagent.settings import Settings


class _Ctx:
    cancelled = False

    def check(self):
        pass


class FakeOpenAI(BaseHTTPRequestHandler):
    grant_plan = True
    deny = False
    challenge = None
    nonce = None
    responses = []
    seen_bodies = []
    refreshes = 0

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == "/api/accounts/authorize":
            assert q["client_id"] == "dynamic_agent_client" and q["ext_agent_host_id"].startswith("urn:uuid:")
            assert "chatgpt.tokens.use.direct" in q["scope"] and q["code_challenge_method"] == "S256"
            assert q["redirect_uri"].startswith("http://127.0.0.1:")
            type(self).challenge, type(self).nonce = q["code_challenge"], q["nonce"]
            back = {"state": q["state"]}
            back.update({"error": "access_denied"} if self.deny else {"code": "c0de", "client_id": "oaiapp_123"})
            self.send_response(302)
            self.send_header("Location", f"{q['redirect_uri']}?{urllib.parse.urlencode(back)}")
            self.end_headers()
        elif u.path == "/v1/models":
            self._json({"models": [{"id": "gpt-plan-test", "visibility": "list"}, {"id": "hidden", "visibility": "hide"}]})
        else:
            self._json({}, 404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        raw = self.rfile.read(length).decode()
        if self.path == "/api/accounts/oauth/token":
            form = {k: v[0] for k, v in urllib.parse.parse_qs(raw).items()}
            if form["grant_type"] == "authorization_code":
                digest = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).rstrip(b"=")
                assert digest.decode() == self.challenge and form["client_id"] == "oaiapp_123"
                assert form["resource"] == chatgpt_auth.API_BASE
            else:
                type(self).refreshes += 1
            claims = base64.urlsafe_b64encode(json.dumps({"email": "simon@usc.edu", "nonce": self.nonce}).encode()).decode()
            scope = "openid profile email offline_access resource.invoke" + (" chatgpt.tokens.use.direct" if self.grant_plan else "")
            return self._json({"access_token": f"at{type(self).refreshes}", "refresh_token": "rt", "expires_in": 3600,
                               "scope": scope, "id_token": f"x.{claims}.y"})
        if self.path == "/v1/responses":
            body = json.loads(raw)
            type(self).seen_bodies.append(body)
            assert self.headers["Authorization"].startswith("Bearer at")
            output = type(self).responses.pop(0)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for ev in ({"type": "response.created"}, {"type": "response.output_text.delta", "delta": "x"},
                       {"type": "response.completed", "response": {"output": output}}):
                self.wfile.write(f"event: {ev['type']}\ndata: {json.dumps(ev)}\n\n".encode())
            return
        self._json({}, 404)


@pytest.fixture
def fake_openai(monkeypatch):
    FakeOpenAI.grant_plan, FakeOpenAI.deny, FakeOpenAI.refreshes = True, False, 0
    FakeOpenAI.responses, FakeOpenAI.seen_bodies = [], []
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), FakeOpenAI)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}"
    monkeypatch.setattr(chatgpt_auth, "AUTH_BASE", base)
    monkeypatch.setattr(chatgpt_auth, "API_BASE", base + "/v1")
    monkeypatch.setattr(chatgpt_auth, "PREFERRED_PORT", 0)
    yield base
    httpd.shutdown()


def browser(url):
    """Pretend to be the browser: follow OpenAI's redirect to Little Guy's callback."""
    def go():
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None
        try:
            urllib.request.build_opener(NoRedirect).open(url)
        except urllib.error.HTTPError as exc:
            urllib.request.urlopen(exc.headers["Location"]).read()
    threading.Thread(target=go, daemon=True).start()


def test_sign_in_and_use_the_plan(fake_openai):
    import urllib.error  # noqa: F401  (used by browser())
    result = chatgpt_auth.sign_in(_Ctx(), open_browser=browser, timeout=10)
    assert result["ok"] and result["email"] == "simon@usc.edu"
    assert chatgpt_auth.signed_in()
    assert json.loads((chatgpt_auth.STORE / "client.json").read_text())["client_id"] == "oaiapp_123"

    s = Settings()
    assert llm.choose_provider(s) == "chatgpt"  # auto prefers the plan over API keys
    assert llm.chatgpt_model(s) == "gpt-plan-test"
    assert llm.describe(s).startswith("ChatGPT plan (signed in as simon@usc.edu")

    FakeOpenAI.responses = [
        [{"type": "function_call", "call_id": "c1", "name": "little_guy.find_on_screen", "arguments": '{"label": "Sort"}'}],
        [{"type": "message", "content": [{"type": "output_text", "text": "Then pick Date."}]}],
    ]
    chat = llm.new_chat(s)
    tools = [llm.ToolSpec("find_on_screen", "point", {"type": "object", "properties": {"label": {"type": "string"}}})]
    turn = chat.ask("be nice", [llm.text_part("help me sort")], tools)
    assert turn.calls[0].name == "find_on_screen" and turn.calls[0].args == {"label": "Sort"}
    chat.defer([llm.ToolResult("c1", "pointed")])
    turn = chat.ask("be nice", [llm.text_part("and then?")], tools)
    assert turn.text == "Then pick Date."

    first, second = FakeOpenAI.seen_bodies
    for b in (first, second):
        assert b["store"] is False and b["stream"] is True
        assert "previous_response_id" not in b and "max_output_tokens" not in b and "temperature" not in b
        assert b["tools"][0]["type"] == "namespace" and b["tools"][0]["tools"][0]["name"] == "find_on_screen"
        assert b["instructions"] == "be nice"
        assert all(i.get("role") != "system" for i in b["input"])
    # The second request resends the whole conversation, with the tool result.
    kinds = [i.get("type") or i.get("role") for i in second["input"]]
    assert kinds == ["user", "function_call", "function_call_output", "user"]


def test_plan_permission_not_granted_keeps_api_key(fake_openai, monkeypatch):
    FakeOpenAI.grant_plan = False
    result = chatgpt_auth.sign_in(_Ctx(), open_browser=browser, timeout=10)
    assert result["ok"] is False and "API key" in result["message"]
    assert not chatgpt_auth.signed_in()
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    assert llm.choose_provider(Settings()) == "anthropic"


def test_consent_declined(fake_openai):
    FakeOpenAI.deny = True
    result = chatgpt_auth.sign_in(_Ctx(), open_browser=browser, timeout=10)
    assert result["ok"] is False and "cancelled" in result["message"]


def test_expired_token_refreshes(fake_openai):
    chatgpt_auth.sign_in(_Ctx(), open_browser=browser, timeout=10)
    creds = json.loads((chatgpt_auth.STORE / "credentials.json").read_text())
    creds["expires_at"] = 0
    (chatgpt_auth.STORE / "credentials.json").write_text(json.dumps(creds))
    assert chatgpt_auth.access_token() == "at1" and FakeOpenAI.refreshes == 1
    assert chatgpt_auth.access_token() == "at1" and FakeOpenAI.refreshes == 1  # cached until near expiry


def test_signed_out_raises_cleanly():
    with pytest.raises(AgentError):
        chatgpt_auth.access_token()


def test_usage_limit_error_is_friendly(monkeypatch):
    class Resp(Exception):
        pass

    def fake_urlopen(req, timeout=0):
        import io
        import urllib.error
        body = io.BytesIO(json.dumps({"error": {"code": "subscription_sharing_usage_limit_exceeded"}}).encode())
        raise urllib.error.HTTPError(req.full_url, 429, "limit", {}, body)

    monkeypatch.setattr(llm.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(llm.LLMError, match="usage limit"):
        llm._stream_responses("http://x/v1/responses", "t", {}, 5)
