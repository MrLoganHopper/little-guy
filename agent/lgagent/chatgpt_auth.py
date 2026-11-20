"""Sign in with ChatGPT, so Little Guy can run on your ChatGPT plan instead of
an API key. Follows OpenAI's flow for open-source, locally hosted apps:
https://developers.openai.com/siwc/token-sharing-open-source

  * First sign-in registers Little Guy with your account ("dynamic_agent_client"),
    and OpenAI hands back a client id we keep for later sign-ins.
  * The browser shows OpenAI's own sign-in and consent page; Little Guy never
    sees your password. You pick which workspace (personal or school) to use.
  * Tokens are saved in agent/.chatgpt/ (git-ignored). Access tokens last an
    hour and are refreshed automatically; delete the folder to sign out.

Whether a given plan may be used (Plus/Pro yes; Edu/Enterprise per OpenAI's
policy) is decided by OpenAI at consent time: if the plan permission isn't
granted, we report that and the API keys keep working.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, Callable

from .errors import AgentError
from .protocol import log

AUTH_BASE = "https://auth.openai.com"
API_BASE = "https://api.openai.com/v1"
PLAN_SCOPE = "chatgpt.tokens.use.direct"
SCOPES = f"openid profile email offline_access resource.invoke {PLAN_SCOPE}"
CALLBACK_PATH = "/auth/callback"
PREFERRED_PORT = 1455

STORE = Path(__file__).resolve().parent.parent / ".chatgpt"
_lock = threading.Lock()


# ----- storage ------------------------------------------------------------------
def _read(name: str) -> dict[str, Any]:
    path = STORE / name
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _write(name: str, data: dict[str, Any]) -> None:
    STORE.mkdir(parents=True, exist_ok=True)
    path = STORE / name
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def host_id() -> str:
    """A stable id for this computer, created once (the docs require it to persist)."""
    data = _read("host.json")
    if not data.get("ext_agent_host_id"):
        data = {"ext_agent_host_id": f"urn:uuid:{uuid.uuid4()}"}
        _write("host.json", data)
    return data["ext_agent_host_id"]


def credentials() -> dict[str, Any]:
    return _read("credentials.json")


def signed_in() -> bool:
    c = credentials()
    return bool(c.get("refresh_token") and PLAN_SCOPE in str(c.get("scope", "")).split())


def sign_out() -> None:
    try:
        (STORE / "credentials.json").unlink()
    except FileNotFoundError:
        pass


def describe() -> str:
    c = credentials()
    if not c:
        return "not signed in"
    who = c.get("email") or "your account"
    if PLAN_SCOPE not in str(c.get("scope", "")).split():
        return f"signed in as {who}, but plan use wasn't granted"
    return f"signed in as {who}"


# ----- HTTP helpers --------------------------------------------------------------
def _post_form(url: str, form: dict[str, str], timeout: float = 30) -> dict[str, Any]:
    data = urllib.parse.urlencode(form).encode()
    req = urllib.request.Request(url, data=data, method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded",
                                          "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")
        try:
            err = json.loads(body)
        except ValueError:
            err = {"error": "http_error", "error_description": body[:300]}
        err["_status"] = exc.code
        return err
    except urllib.error.URLError as exc:
        raise AgentError("chatgpt_offline", f"Couldn't reach OpenAI to sign in ({exc.reason}).") from exc


def _jwt_claims(token: str) -> dict[str, Any]:
    """Read (not verify) an ID token's claims. It came straight from OpenAI over TLS."""
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        return json.loads(base64.urlsafe_b64decode(payload))
    except (IndexError, ValueError):
        return {}


def _pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(64)[:96]
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


# ----- loopback listener -----------------------------------------------------------
class _Callback(BaseHTTPRequestHandler):
    result: dict[str, str] = {}
    done = threading.Event()

    def log_message(self, *a: Any) -> None:  # quiet
        pass

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != CALLBACK_PATH:
            self.send_response(404)
            self.end_headers()
            return
        params = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        type(self).result = params
        ok = "code" in params and "error" not in params
        msg = ("You're signed in. You can close this tab and go back to Little Guy."
               if ok else "Sign-in didn't finish. You can close this tab; Little Guy will explain.")
        body = (f"<!doctype html><meta charset=utf-8><title>Little Guy</title>"
                f"<body style='font:16px system-ui;padding:40px'><h2>Little Guy</h2><p>{msg}</p>").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        type(self).done.set()


def _listen() -> HTTPServer:
    _Callback.result = {}
    _Callback.done = threading.Event()
    for port in (PREFERRED_PORT, 0):  # fall back to any free port
        try:
            return HTTPServer(("127.0.0.1", port), _Callback)
        except OSError:
            continue
    raise AgentError("chatgpt_port", "Couldn't open a local port for the sign-in callback.")


# ----- sign-in ------------------------------------------------------------------------
def sign_in(ctx: Any, open_browser: Callable[[str], Any] = webbrowser.open, timeout: float = 300) -> dict[str, Any]:
    """Run the browser sign-in. Returns {"ok": bool, "message": str, ...}."""
    server = _listen()
    port = server.server_address[1]
    redirect = f"http://127.0.0.1:{port}{CALLBACK_PATH}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        saved = _read("client.json").get("client_id")
        verifier, challenge = _pkce()
        state, nonce = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        params = {
            "response_type": "code",
            "client_id": saved or "dynamic_agent_client",
            "redirect_uri": redirect,
            "scope": SCOPES,
            "resource": API_BASE,
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
        if not saved:
            params["ext_agent_host_id"] = host_id()
            params["agent_name_hint"] = "Little Guy"
        url = f"{AUTH_BASE}/api/accounts/authorize?{urllib.parse.urlencode(params)}"
        log("chatgpt: opening the browser to sign in")
        open_browser(url)

        deadline = time.monotonic() + timeout
        while not _Callback.done.wait(0.25):
            ctx.check()
            if time.monotonic() > deadline:
                raise AgentError("chatgpt_timeout", "Sign-in timed out. Try again from the menu.")
        got = dict(_Callback.result)
    finally:
        server.shutdown()
        server.server_close()

    if got.get("state") != state:
        raise AgentError("chatgpt_state", "Sign-in reply didn't match (state). Please try again.")
    if got.get("error"):
        if got["error"] == "access_denied":
            return {"ok": False, "message": "Sign-in was cancelled, or this account's plan can't be used by apps. "
                                            "I'll keep using your API key."}
        return {"ok": False, "message": f"Sign-in failed: {got.get('error_description') or got['error']}"}

    client_id = got.get("client_id") or saved
    if not client_id or client_id == "dynamic_agent_client":
        raise AgentError("chatgpt_client", "OpenAI didn't return a client id for Little Guy.")
    _write("client.json", {"client_id": client_id})  # saved before the exchange, per the docs

    tok = _post_form(f"{AUTH_BASE}/api/accounts/oauth/token", {
        "grant_type": "authorization_code",
        "client_id": client_id,
        "code": got.get("code", ""),
        "code_verifier": verifier,
        "redirect_uri": redirect,
        "resource": API_BASE,
    })
    if "access_token" not in tok:
        return {"ok": False, "message": f"Sign-in failed at the token step: "
                                        f"{tok.get('error_description') or tok.get('error') or 'unknown error'}"}

    claims = _jwt_claims(tok.get("id_token", ""))
    if claims.get("nonce") and claims["nonce"] != nonce:
        raise AgentError("chatgpt_nonce", "Sign-in reply didn't match (nonce). Please try again.")
    creds = _store_tokens(tok, client_id, email=claims.get("email"))
    if PLAN_SCOPE not in creds["scope"].split():
        return {"ok": False, "email": creds.get("email"),
                "message": f"Signed in as {creds.get('email') or 'you'}, but OpenAI didn't allow this account's "
                           "plan to be used in other apps (school and work plans often can't). "
                           "I'll keep using your API key."}
    return {"ok": True, "email": creds.get("email"),
            "message": f"Signed in with ChatGPT as {creds.get('email') or 'you'}. "
                       "I'll use your ChatGPT plan instead of your API key."}


def _store_tokens(tok: dict[str, Any], client_id: str, email: str | None = None) -> dict[str, Any]:
    old = credentials()
    creds = {
        "client_id": client_id,
        "access_token": tok["access_token"],
        "refresh_token": tok.get("refresh_token") or old.get("refresh_token"),
        "expires_at": time.time() + float(tok.get("expires_in") or 3600),
        "scope": str(tok.get("scope") or old.get("scope") or ""),
        "email": email or old.get("email"),
    }
    _write("credentials.json", creds)
    return creds


_REFRESH_DEAD = {"invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
                 "refresh_token_invalidated", "refresh_token_reused"}


def access_token() -> str:
    """A valid access token, refreshed when it's about to expire."""
    with _lock:
        c = credentials()
        if not c.get("refresh_token"):
            raise AgentError("chatgpt_signed_out", "Not signed in with ChatGPT.")
        if c.get("access_token") and float(c.get("expires_at", 0)) - time.time() > 120:
            return str(c["access_token"])
        tok = _post_form(f"{AUTH_BASE}/api/accounts/oauth/token", {
            "grant_type": "refresh_token",
            "client_id": str(c.get("client_id", "")),
            "refresh_token": str(c["refresh_token"]),
            "resource": API_BASE,
        })
        if "access_token" in tok:
            return str(_store_tokens(tok, str(c.get("client_id")))["access_token"])
        if tok.get("error") in _REFRESH_DEAD:
            sign_out()
            raise AgentError("chatgpt_signed_out", "Your ChatGPT sign-in expired. Sign in again from the menu.")
        raise AgentError("chatgpt_refresh", f"Couldn't refresh the ChatGPT sign-in: "
                                            f"{tok.get('error_description') or tok.get('error')}")


_models_cache: tuple[float, list[str]] = (0.0, [])


def models() -> list[str]:
    """Models your plan offers to apps (cached for an hour)."""
    global _models_cache
    if time.time() - _models_cache[0] < 3600 and _models_cache[1]:
        return _models_cache[1]
    req = urllib.request.Request(f"{API_BASE}/models", headers={"Authorization": f"Bearer {access_token()}"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, ValueError) as exc:
        log("chatgpt: couldn't list models:", exc)
        return _models_cache[1]
    items = data.get("models") or data.get("data") or []
    names = [str(m.get("id") or m.get("slug") or m.get("name")) for m in items
             if isinstance(m, dict) and m.get("visibility", "list") == "list"]
    _models_cache = (time.time(), [n for n in names if n and n != "None"])
    return _models_cache[1]
