"""Talks to AI providers over plain HTTPS (no SDKs, so nothing breaks when an
SDK changes, and nothing needs compiling on ARM laptops).

Providers:
  anthropic  ANTHROPIC_API_KEY  Messages API
  openai     OPENAI_API_KEY     Responses API

Both expose the same small interface: a Chat that can be started with a
system prompt, user content (text and images) and tools, and continued with
tool results until the model answers in plain text.
"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any

ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
OPENAI_URL = "https://api.openai.com/v1/responses"


class LLMError(Exception):
    pass


@dataclass
class ToolSpec:
    name: str
    description: str
    schema: dict[str, Any]


@dataclass
class ToolCall:
    id: str
    name: str
    args: dict[str, Any]


@dataclass
class ToolResult:
    call_id: str
    text: str
    is_error: bool = False


@dataclass
class Turn:
    text: str
    calls: list[ToolCall] = field(default_factory=list)


def text_part(text: str) -> dict[str, Any]:
    return {"kind": "text", "text": text}


def image_part(png_b64: str) -> dict[str, Any]:
    return {"kind": "image", "png_b64": png_b64}


def post_json(url: str, headers: dict[str, str], body: dict[str, Any], timeout: float) -> dict[str, Any]:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST",
                                 headers={"Content-Type": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:600]
        raise LLMError(f"{url} returned {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise LLMError(f"couldn't reach {url}: {exc.reason}") from exc


def _safe_schema(schema: dict[str, Any] | None) -> dict[str, Any]:
    s = dict(schema or {})
    s.setdefault("type", "object")
    s.setdefault("properties", {})
    return s


# ---------------------------------------------------------------------------
class Chat:
    """A conversation with tool use that can continue across questions.

    ask()          first question starts the chat, later ones continue it
    send_results() answer the model's tool calls within one question
    defer()        tool results to deliver with the NEXT question (used when a
                   question ends on a tool call, e.g. pointing at something)
    """

    def __init__(self) -> None:
        self.fresh = True
        self.pending: list[ToolResult] = []

    def ask(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        if self.fresh:
            self.fresh = False
            return self.start(system, content, tools)
        return self.follow_up(system, content, tools)

    def defer(self, results: list[ToolResult]) -> None:
        self.pending.extend(results)

    def start(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        raise NotImplementedError

    def follow_up(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        raise NotImplementedError

    def send_results(self, results: list[ToolResult]) -> Turn:
        raise NotImplementedError


def _trim(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit] + f"\n...[trimmed {len(text) - limit} characters]"


class AnthropicChat(Chat):
    def __init__(self, model: str, timeout: float, max_tokens: int = 1200, keep_exchanges: int = 10,
                 old_result_chars: int = 1500) -> None:
        super().__init__()
        self.model = model
        self.timeout = timeout
        self.max_tokens = max_tokens
        self.keep_exchanges = keep_exchanges
        self.old_result_chars = old_result_chars
        self.system = ""
        self.tools: list[dict[str, Any]] = []
        self.messages: list[dict[str, Any]] = []
        self.exchange_starts: list[int] = []

    def _content(self, parts: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out = []
        for p in parts:
            if p["kind"] == "text":
                out.append({"type": "text", "text": p["text"]})
            else:
                out.append({"type": "image", "source": {"type": "base64", "media_type": "image/png",
                                                         "data": p["png_b64"]}})
        return out

    def _set(self, system: str, tools: list[ToolSpec]) -> None:
        self.system = system
        self.tools = [{"name": t.name, "description": t.description[:1000], "input_schema": _safe_schema(t.schema)}
                      for t in tools]

    def _call(self) -> Turn:
        body: dict[str, Any] = {"model": self.model, "max_tokens": self.max_tokens, "system": self.system,
                                "messages": self.messages}
        if self.tools:
            body["tools"] = self.tools
        resp = post_json(ANTHROPIC_URL, {"x-api-key": os.environ.get("ANTHROPIC_API_KEY", ""),
                                         "anthropic-version": "2023-06-01"}, body, self.timeout)
        blocks = resp.get("content") or []
        kept, texts, calls = [], [], []
        for b in blocks:
            if b.get("type") == "text":
                texts.append(b.get("text", ""))
                kept.append({"type": "text", "text": b.get("text", "")})
            elif b.get("type") == "tool_use":
                calls.append(ToolCall(b["id"], b["name"], b.get("input") or {}))
                kept.append({"type": "tool_use", "id": b["id"], "name": b["name"], "input": b.get("input") or {}})
        self.messages.append({"role": "assistant", "content": kept or [{"type": "text", "text": "(no reply)"}]})
        return Turn("".join(texts).strip(), calls)

    @staticmethod
    def _results(results: list[ToolResult]) -> list[dict[str, Any]]:
        return [{"type": "tool_result", "tool_use_id": r.call_id, "content": r.text or "(empty)",
                 "is_error": r.is_error} for r in results]

    def start(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        self._set(system, tools)
        self.messages = [{"role": "user", "content": self._content(content)}]
        self.exchange_starts = [0]
        return self._call()

    def follow_up(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        self._set(system, tools)
        self._compact()
        blocks = self._results(self.pending) + self._content(content)
        self.pending = []
        self.exchange_starts.append(len(self.messages))
        self.messages.append({"role": "user", "content": blocks})
        self._drop_old()
        return self._call()

    def send_results(self, results: list[ToolResult]) -> Turn:
        self.messages.append({"role": "user", "content": self._results(results)})
        return self._call()

    def _compact(self) -> None:
        """Shrink tool results from earlier questions; the answers stay intact."""
        for m in self.messages:
            if m["role"] != "user" or not isinstance(m["content"], list):
                continue
            for b in m["content"]:
                if b.get("type") == "tool_result" and isinstance(b.get("content"), str):
                    b["content"] = _trim(b["content"], self.old_result_chars)
                elif b.get("type") == "image":
                    b.clear()
                    b.update({"type": "text", "text": "[image from an earlier question]"})

    def _drop_old(self) -> None:
        """Keep the last N questions. The first kept message must not answer a dropped tool call."""
        if len(self.exchange_starts) <= self.keep_exchanges:
            return
        cut = self.exchange_starts[-self.keep_exchanges]
        self.messages = self.messages[cut:]
        self.exchange_starts = [i - cut for i in self.exchange_starts[-self.keep_exchanges:]]
        first = self.messages[0]
        first["content"] = [b for b in first["content"] if b.get("type") != "tool_result"] or \
            [{"type": "text", "text": "(continuing)"}]


class OpenAIChat(Chat):
    """Uses the Responses API; OpenAI keeps the history server-side (previous_response_id)."""

    def __init__(self, model: str, timeout: float, max_tokens: int = 1200) -> None:
        super().__init__()
        self.model = model
        self.timeout = timeout
        self.max_tokens = max_tokens
        self.system = ""
        self.tools: list[dict[str, Any]] = []
        self.previous_id: str | None = None

    def _set(self, system: str, tools: list[ToolSpec]) -> None:
        self.system = system
        self.tools = [{"type": "function", "name": t.name, "description": t.description[:1000],
                       "parameters": _safe_schema(t.schema)} for t in tools]

    def _call(self, input_items: list[dict[str, Any]]) -> Turn:
        body: dict[str, Any] = {"model": self.model, "instructions": self.system, "input": input_items,
                                "max_output_tokens": self.max_tokens, "truncation": "auto"}
        if self.tools:
            body["tools"] = self.tools
        if self.previous_id:
            body["previous_response_id"] = self.previous_id
        resp = post_json(OPENAI_URL, {"Authorization": f"Bearer {os.environ.get('OPENAI_API_KEY', '')}"},
                         body, self.timeout)
        self.previous_id = resp.get("id")
        texts, calls = [], []
        for item in resp.get("output") or []:
            if item.get("type") == "message":
                for c in item.get("content") or []:
                    if c.get("type") in ("output_text", "text"):
                        texts.append(c.get("text", ""))
            elif item.get("type") == "function_call":
                try:
                    args = json.loads(item.get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = {}
                calls.append(ToolCall(item.get("call_id") or item.get("id", ""), item.get("name", ""), args))
        return Turn("".join(texts).strip(), calls)

    @staticmethod
    def _user(content: list[dict[str, Any]]) -> dict[str, Any]:
        parts = []
        for p in content:
            if p["kind"] == "text":
                parts.append({"type": "input_text", "text": p["text"]})
            else:
                parts.append({"type": "input_image", "image_url": f"data:image/png;base64,{p['png_b64']}"})
        return {"role": "user", "content": parts}

    @staticmethod
    def _outputs(results: list[ToolResult]) -> list[dict[str, Any]]:
        return [{"type": "function_call_output", "call_id": r.call_id,
                 "output": ("ERROR: " if r.is_error else "") + (r.text or "(empty)")} for r in results]

    def start(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        self._set(system, tools)
        self.previous_id = None
        return self._call([self._user(content)])

    def follow_up(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        self._set(system, tools)
        items = self._outputs(self.pending) + [self._user(content)]
        self.pending = []
        return self._call(items)

    def send_results(self, results: list[ToolResult]) -> Turn:
        return self._call(self._outputs(results))


class ChatGPTChat(Chat):
    """Runs on the user's ChatGPT plan (Sign in with ChatGPT).

    OpenAI's rules for plan-funded requests: stream=true, store=false, no
    previous_response_id (we resend the history), no max_output_tokens or
    temperature, no system-role items (we use "instructions"), and function
    tools grouped in a namespace.
    """

    NAMESPACE = "little_guy"

    def __init__(self, model: str, timeout: float, keep_exchanges: int = 10, old_result_chars: int = 1500) -> None:
        super().__init__()
        self.model = model
        self.timeout = timeout
        self.keep_exchanges = keep_exchanges
        self.old_result_chars = old_result_chars
        self.system = ""
        self.tools: list[dict[str, Any]] = []
        self.items: list[dict[str, Any]] = []
        self.exchange_starts: list[int] = []

    def _set(self, system: str, tools: list[ToolSpec]) -> None:
        self.system = system
        funcs = [{"type": "function", "name": t.name, "description": t.description[:1000],
                  "parameters": _safe_schema(t.schema)} for t in tools]
        self.tools = [{"type": "namespace", "name": self.NAMESPACE, "description": "Little Guy's tools",
                       "tools": funcs}] if funcs else []

    @staticmethod
    def _user(content: list[dict[str, Any]]) -> dict[str, Any]:
        return OpenAIChat._user(content)

    def _strip_ns(self, name: str) -> str:
        for sep in (".", "__", "/", ":"):
            prefix = self.NAMESPACE + sep
            if name.startswith(prefix):
                return name[len(prefix):]
        return name

    def _call(self) -> Turn:
        from . import chatgpt_auth

        body: dict[str, Any] = {"model": self.model, "instructions": self.system, "input": self.items,
                                "store": False, "stream": True}
        if self.tools:
            body["tools"] = self.tools
        output = _stream_responses(f"{chatgpt_auth.API_BASE}/responses", chatgpt_auth.access_token(), body,
                                   self.timeout)
        texts, calls = [], []
        for item in output:
            if item.get("type") == "message":
                parts = [c.get("text", "") for c in item.get("content") or [] if c.get("type") in ("output_text", "text")]
                texts.extend(parts)
                if parts:
                    self.items.append({"role": "assistant", "content": [{"type": "output_text", "text": "".join(parts)}]})
            elif item.get("type") == "function_call":
                raw_name = str(item.get("name", ""))
                try:
                    args = json.loads(item.get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = {}
                call_id = item.get("call_id") or item.get("id", "")
                calls.append(ToolCall(call_id, self._strip_ns(raw_name), args))
                replay = {"type": "function_call", "call_id": call_id, "name": raw_name,
                          "arguments": item.get("arguments") or "{}"}
                if item.get("namespace"):
                    replay["namespace"] = item["namespace"]
                self.items.append(replay)
        return Turn("".join(texts).strip(), calls)

    @staticmethod
    def _outputs(results: list[ToolResult]) -> list[dict[str, Any]]:
        return OpenAIChat._outputs(results)

    def start(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        self._set(system, tools)
        self.items = [self._user(content)]
        self.exchange_starts = [0]
        return self._call()

    def follow_up(self, system: str, content: list[dict[str, Any]], tools: list[ToolSpec]) -> Turn:
        self._set(system, tools)
        self._compact()
        self.exchange_starts.append(len(self.items))
        self.items += self._outputs(self.pending) + [self._user(content)]
        self.pending = []
        self._drop_old()
        return self._call()

    def send_results(self, results: list[ToolResult]) -> Turn:
        self.items += self._outputs(results)
        return self._call()

    def _compact(self) -> None:
        for it in self.items:
            if it.get("type") == "function_call_output" and isinstance(it.get("output"), str):
                it["output"] = _trim(it["output"], self.old_result_chars)
            elif it.get("role") == "user":
                for part in it.get("content") or []:
                    if part.get("type") == "input_image":
                        part.clear()
                        part.update({"type": "input_text", "text": "[image from an earlier question]"})

    def _drop_old(self) -> None:
        if len(self.exchange_starts) <= self.keep_exchanges:
            return
        cut = self.exchange_starts[-self.keep_exchanges]
        self.items = self.items[cut:]
        self.exchange_starts = [i - cut for i in self.exchange_starts[-self.keep_exchanges:]]
        # Outputs for calls that were dropped would be orphans.
        while self.items and self.items[0].get("type") == "function_call_output":
            self.items.pop(0)
            self.exchange_starts = [max(0, i - 1) for i in self.exchange_starts]


_FRIENDLY = {
    "subscription_sharing_usage_limit_exceeded": "You've hit your ChatGPT plan's usage limit for apps. "
                                                 "Check ChatGPT settings > Usage, or switch Little Guy to an API key.",
    "subscription_sharing_user_not_eligible": "This ChatGPT account's plan can't be used by other apps.",
    "subscription_sharing_usage_unavailable": "ChatGPT plan usage is temporarily unavailable. Try again shortly.",
    "subscription_sharing_user_unavailable": "ChatGPT plan usage is temporarily unavailable. Try again shortly.",
    "subscription_sharing_invalid_user": "Your ChatGPT sign-in wasn't accepted. Try signing in again.",
}


def _stream_responses(url: str, token: str, body: dict[str, Any], timeout: float) -> list[dict[str, Any]]:
    """POST a streaming Responses request; return the completed response's output items."""
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST", headers={
        "Content-Type": "application/json", "Accept": "text/event-stream", "Authorization": f"Bearer {token}"})
    try:
        resp = urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        try:
            err = (json.loads(detail).get("error") or {})
        except ValueError:
            err = {}
        code = str(err.get("code") or "")
        if code == "subscription_sharing_unsupported_capability":
            raise LLMError(f"ChatGPT plan mode doesn't support '{err.get('param')}': {err.get('message', '')}") from exc
        raise LLMError(_FRIENDLY.get(code) or f"ChatGPT returned {exc.code}: {detail[:400]}") from exc
    except urllib.error.URLError as exc:
        raise LLMError(f"couldn't reach ChatGPT: {exc.reason}") from exc

    data_lines: list[str] = []
    with resp:
        for raw in resp:
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if line.startswith("data:"):
                data_lines.append(line[5:].lstrip())
                continue
            if line or not data_lines:
                continue
            payload = "\n".join(data_lines)
            data_lines = []
            if payload == "[DONE]":
                break
            try:
                event = json.loads(payload)
            except json.JSONDecodeError:
                continue
            kind = event.get("type")
            if kind == "response.completed":
                return list((event.get("response") or {}).get("output") or [])
            if kind in ("response.failed", "error"):
                err = (event.get("response") or {}).get("error") or event.get("error") or {}
                code = str(err.get("code") or "")
                raise LLMError(_FRIENDLY.get(code) or f"ChatGPT failed: {err.get('message') or code or 'unknown'}")
            if kind == "response.incomplete":
                out = list((event.get("response") or {}).get("output") or [])
                if out:
                    return out
                raise LLMError("ChatGPT stopped before finishing the answer.")
    raise LLMError("The ChatGPT stream ended before the answer was complete.")


# ---------------------------------------------------------------------------
def choose_provider(settings: Any) -> str | None:
    """'anthropic', 'openai' or None, based on settings and which keys exist."""
    if not settings.get("ai", "enabled", default=True):
        return None
    from . import chatgpt_auth

    wanted = str(settings.get("ai", "provider", default="auto")).lower()
    has = {
        "chatgpt": chatgpt_auth.signed_in(),
        "anthropic": bool(os.environ.get("ANTHROPIC_API_KEY")),
        "openai": bool(os.environ.get("OPENAI_API_KEY")),
    }
    if wanted in has:
        return wanted if has[wanted] else None
    # "auto": your ChatGPT plan first (no API cost), then API keys.
    for name in ("chatgpt", "anthropic", "openai"):
        if has[name]:
            return name
    return None


def chatgpt_model(settings: Any) -> str:
    from . import chatgpt_auth

    chosen = str(settings.get("ai", "chatgptModel", default="") or "")
    if chosen:
        return chosen
    available = chatgpt_auth.models()
    return available[0] if available else "gpt-6.1-sol"


def new_chat(settings: Any, max_tokens: int = 1200) -> Chat | None:
    provider = choose_provider(settings)
    timeout = float(settings.get("ai", "timeoutSeconds", default=25))
    if provider == "anthropic":
        return AnthropicChat(settings.get("ai", "anthropicModel", default="claude-sonnet-5-5"), timeout, max_tokens)
    if provider == "openai":
        return OpenAIChat(settings.get("ai", "openaiModel", default="gpt-6.1-terra"), timeout, max_tokens)
    if provider == "chatgpt":
        return ChatGPTChat(chatgpt_model(settings), max(timeout, 60))
    return None


def describe(settings: Any) -> str:
    provider = choose_provider(settings)
    if provider == "anthropic":
        return f"anthropic:{settings.get('ai', 'anthropicModel')}"
    if provider == "openai":
        return f"openai:{settings.get('ai', 'openaiModel')}"
    if provider == "chatgpt":
        from . import chatgpt_auth

        return f"ChatGPT plan ({chatgpt_auth.describe()})"
    if not settings.get("ai", "enabled", default=True):
        return "off (disabled in settings)"
    return "off (no API key)"
