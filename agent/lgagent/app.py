"""Wires adapter, locator, tutorials and AI into request handlers.

To add a new request type: write a method `def my_thing(self, msg, ctx)` that
returns a dict, then register it in `handlers()` below. Document it in
docs/PROTOCOL.md and add the type to desktop/src/shared/protocol.ts.
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path
from typing import Any

from . import __version__, llm, protocol
from . import chatgpt_auth
from .ai import AIClient, load_dotenv
from .assistant import Assistant, looks_like_guide
from .connections import ConnectionManager
from .drawing import focus_elements, parse_focus
from .errors import AgentError
from .locator import Found, Locator
from .permissions import PermissionStore
from .platform import PlatformAdapter, Rect, get_adapter
from .server import RequestContext, Server
from .settings import Settings
from .tutorials import Step, Tutorial, TutorialLibrary, TutorialSession, parse_check, scripted_rect
from .voice import VoiceService, app_name

AGENT_DIR = Path(__file__).resolve().parent.parent
ROOT = AGENT_DIR.parent
DEFAULT_PERMISSIONS = ROOT / "customize" / "permissions.jsonc"


class Agent:
    def __init__(self, adapter: PlatformAdapter | None = None, settings: Settings | None = None) -> None:
        self.settings = settings or Settings()
        self.adapter = adapter or get_adapter()
        self.ai = AIClient(self.settings)
        self.locator = Locator(self.adapter, self.ai, self.settings)
        self.tutorials = TutorialLibrary()
        self.session: TutorialSession | None = None
        self.connections = ConnectionManager()
        self.permissions = PermissionStore(DEFAULT_PERMISSIONS)
        self.assistant = Assistant(self.settings, self.locator, self.connections, self.adapter, self.permissions)
        self.assistant.context_path = ROOT / "customize" / "context.md"
        self.assistant.lesson_starter = self.start_lesson
        self.voice = VoiceService()

    def handlers(self) -> dict[str, Any]:
        return {
            "ping": self.ping,
            "ask": self.ask,
            "locate": self.ask,
            "tutorial.list": self.tutorial_list,
            "tutorial.start": self.tutorial_start,
            "tutorial.next": self.tutorial_next,
            "tutorial.back": self.tutorial_back,
            "tutorial.repeat": self.tutorial_repeat,
            "tutorial.stop": self.tutorial_stop,
            "tutorial.verify": self.tutorial_verify,
            "debug.cursor": self.debug_cursor,
            "debug.elements": self.debug_elements,
            "connections.status": self.connections_status,
            "conversation.reset": self.conversation_reset,
            "permissions.list": self.permissions_list,
            "permissions.revoke": self.permissions_revoke,
            "watch.click": self.watch_click,
            "chatgpt.signin": self.chatgpt_signin,
            "chatgpt.signout": self.chatgpt_signout,
            "voice.listen": self.voice_listen,
        }

    def notifications(self) -> dict[str, Any]:
        return {"configure": self.configure, "voice.stop": self.voice_stop,
                "voice.wake": self.voice_wake, "voice.followup": self.voice_followup}

    # ----- notifications ------------------------------------------------
    def reload_env(self) -> None:
        env_file = AGENT_DIR / ".env"
        stamp = env_file.stat().st_mtime if env_file.is_file() else 0.0
        if stamp == getattr(self, "_env_stamp", None):
            return
        self._env_stamp = stamp
        load_dotenv(str(env_file), override=True)
        if self.connections.path:  # URLs and keys may have changed
            self.connections.set_path(str(self.connections.path))

    def configure(self, msg: dict[str, Any]) -> None:
        self.reload_env()
        self.settings.update(msg.get("settings") or {})
        self.tutorials.load_dir(self.settings.get("tutorialsDir"))
        if self.settings.get("contextFile"):
            self.assistant.context_path = Path(self.settings.get("contextFile"))
        self.connections.set_path(self.settings.get("connectionsFile") or str(ROOT / "customize" / "connections.jsonc"))
        self.permissions.set_path(self.settings.get("permissionsFile") or str(DEFAULT_PERMISSIONS))
        voice = self.settings.get("voice") or {}
        if voice.get("enabled") is False:
            self.voice.set_status("off (disabled in settings)")
        else:
            self.voice.configure(voice)
        protocol.log(f"configured: ai={self.ai.describe()}, tutorials={list(self.tutorials.items)}, "
                     f"connections={[c.name for c in self.connections.connections]}")

    # ----- requests -----------------------------------------------------
    def ping(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        return {"action": "none", "pong": True}

    def ask(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        text = str(msg.get("text") or msg.get("query") or "").strip()
        if not text:
            raise AgentError("bad_request", "What should I look for?")
        role = msg.get("role")
        focus = msg.get("focus")  # "circle to ask": the area the user circled, physical px
        self.reload_env()
        if self.assistant.available:
            # Fast path: an obvious "where is X" with a confident match needs no AI.
            if looks_like_guide(text) and not focus:
                quick = self.locator.find(text, ctx, role=role, confident_only=True)
                if quick is not None:
                    return self._point(quick)
            return self.assistant.run(text, ctx, focus=focus)
        area = parse_focus(focus)
        if area is not None:
            return self._describe_focus(area, ctx)
        found = self.locator.find(text, ctx, role=role)
        assert found is not None
        return self._point(found)

    def voice_listen(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        """Push-to-talk: record until voice.stop (or the cap), return the transcript.

        Streams {"type": "voice"} events: started, level (~31 Hz), partial.
        The microphone is open only inside this request (SPEC FR-P1).
        """
        extra = [app_name(str(msg.get("app") or ""))]
        words = msg.get("vocabulary")
        if isinstance(words, list):
            extra += [str(w) for w in words]
        return self.voice.listen(ctx.id, ctx.event, ctx.check,
                                 max_seconds=float(msg.get("maxSeconds") or 30),
                                 extra_vocabulary=[w for w in extra if w],
                                 wake=msg.get("wake") is True,
                                 endpoint_ms=int(msg.get("endpointMs") or 1000),
                                 wait_ms=int(msg.get("waitMs") or 6000))

    def voice_stop(self, msg: dict[str, Any]) -> None:
        """The key was released: record the short tail, then finalize (no reply)."""
        self.voice.stop(str(msg.get("target", "")))

    def voice_wake(self, msg: dict[str, Any]) -> None:
        """Turn "listen for my name" on or off: {"on": bool, "words": [...]} (no reply).

        Electron sends on=true only with the user's consent and nothing pausing it.
        """
        words = msg.get("words")
        self.voice.configure_wake(msg.get("on") is True,
                                  [str(w) for w in words] if isinstance(words, list) else None)

    def voice_followup(self, msg: dict[str, Any]) -> None:
        """An answer to a spoken question just finished: {"seconds": 8} to listen for a follow-up."""
        self.voice.follow_up(float(msg.get("seconds") or 0))

    def connections_status(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        ctx.status("working", "Checking your connections...")
        self.reload_env()
        self.connections.set_path(str(self.connections.path) if self.connections.path else None)
        rows = self.connections.status()
        if not rows:
            text = "No connections yet. Add servers in customize/connections.jsonc."
        else:
            lines = []
            for r in rows:
                if r["ok"]:
                    who = f", Composio user {r['user']}" if r.get("user") else ""
                    lines.append(f"OK  {r['name']}: {r['tools']} tools (writes: {r['writes']}{who})")
                else:
                    lines.append(f"X  {r['name']}: {r['problem']}")
            text = "\n".join(lines)
        context = "yes" if self.assistant.read_context() else "empty"
        text += f"\nAI: {self.ai.describe()}. context.md: {context}."
        return {"action": "say", "text": text, "answer": True, "connections": rows}

    def chatgpt_signin(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        ctx.status("waiting", "Finish signing in with ChatGPT in your browser...")
        result = chatgpt_auth.sign_in(ctx)
        self.assistant.reset()  # next question uses the new provider
        model = ""
        if result["ok"]:
            try:
                model = llm.chatgpt_model(self.settings)
            except AgentError as exc:
                model = f"(couldn't list models: {exc.message})"
        text = result["message"] + (f"\nModel: {model}" if model else "")
        return {"action": "say", "text": text, "answer": True, "chatgpt": result}

    def chatgpt_signout(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        chatgpt_auth.sign_out()
        self.assistant.reset()
        return {"action": "say", "text": f"Signed out of ChatGPT. AI now: {self.ai.describe()}.", "answer": True}

    def conversation_reset(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        self.assistant.reset()
        return {"action": "none", "reset": True}

    def permissions_list(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        return {"action": "none", "permissions": self.permissions.list()}

    def permissions_revoke(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        conn = str(msg.get("connection") or "")
        action = str(msg.get("action") or "")
        if not conn or not action:
            raise AgentError("bad_request", "permissions.revoke needs a connection and an action")
        found = self.permissions.revoke(conn, action)
        label = action.replace("#", " ")
        text = (f"Okay, I'll ask before using {conn} ({label}) again." if found
                else f"{conn} ({label}) wasn't always allowed, so nothing changed.")
        return {"action": "say", "text": text, "answer": True, "permissions": self.permissions.list()}

    def watch_click(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        """Resolve when the user clicks inside the given physical-pixel box.

        Electron starts this after pointing during a lesson, so clicking the
        highlighted control moves the lesson on without pressing Next.
        """
        b = msg.get("bounds") or {}
        pad = int(msg.get("padding", 10))
        try:
            rect = Rect.from_xywh(float(b["x"]) - pad, float(b["y"]) - pad,
                                  float(b["width"]) + 2 * pad, float(b["height"]) + 2 * pad)
        except (KeyError, TypeError, ValueError) as exc:
            raise AgentError("bad_request", "watch.click needs bounds") from exc
        clicked = self.adapter.wait_for_click(rect, ctx, float(msg.get("timeoutSeconds", 600)))
        return {"action": "none", "clicked": clicked}

    def start_lesson(self, title: str, steps: list[dict[str, Any]], ctx: RequestContext) -> dict[str, Any]:
        """Turn an AI-planned lesson into a live tutorial (same engine as the .jsonc ones)."""
        tutorial = Tutorial(
            id="lesson",
            title=title,
            steps=[Step(say=str(s["say"]), find=(str(s["label"]).strip() or None) if s.get("label") else None,
                        check=parse_check(s.get("check")))
                   for s in steps],
        )
        self.session = TutorialSession(tutorial)
        return self._run_step(ctx)

    def tutorial_list(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        return {
            "action": "none",
            "tutorials": [t.summary() for t in self.tutorials.items.values()],
            "problems": self.tutorials.errors,
        }

    def tutorial_start(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        tutorial = self.tutorials.get(str(msg.get("tutorial", "")))
        self.session = TutorialSession(tutorial)
        return self._run_step(ctx)

    def tutorial_next(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        session = self._require_session()
        with session.lock:
            if session.index >= len(session.tutorial.steps) - 1:
                self.session = None
                return {"action": "say", "text": "That's everything. Nice work!",
                        "tutorial": {**session.info(), "finished": True}}
            session.index += 1
        return self._run_step(ctx)

    def tutorial_back(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        session = self._require_session()
        with session.lock:
            session.index = max(0, session.index - 1)
        return self._run_step(ctx)

    def tutorial_repeat(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        self._require_session()
        return self._run_step(ctx)

    def tutorial_verify(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        """Is the current lesson step done? Accessibility first, then vision.

        Anything that can't decide (no check, no AI, a slow or unsure answer)
        counts as done, so a check can slow a lesson down but never trap you.
        """
        session = self._require_session()
        step, index = session.step, session.index
        started = time.monotonic()

        def reply(verified: bool, how: str, hint: str = "") -> dict[str, Any]:
            ms = round((time.monotonic() - started) * 1000)
            if not verified:
                with session.lock:
                    fails = session.failed_checks[index] = session.failed_checks.get(index, 0) + 1
                hint = hint or "Hmm, that step doesn't look done yet."
                if fails >= 2:
                    hint += " If you think you've done it, press Skip check."
            protocol.log(f"check step {index + 1}: {'done' if verified else 'not done'} via {how} in {ms} ms")
            return {"action": "none", "verified": verified, "hint": hint, "how": how, "elapsedMs": ms,
                    "tutorial": session.info()}

        check = step.check
        if not check:
            return reply(True, "skipped")

        visible = check.get("visible")
        if visible:
            deadline = started + 1.5
            while True:
                ctx.check()
                try:
                    if self.locator.find(visible, ctx, confident_only=True) is not None:
                        return reply(True, "accessibility")
                except AgentError:
                    pass
                if time.monotonic() >= deadline:
                    break
                time.sleep(0.3)

        if not (self.ai.available and self.settings.get("ai", "vision", default=True)):
            return reply(True, "skipped")
        window = self.adapter.target_window()
        image = self.adapter.capture(window.rect) if window else None
        if image is None:
            return reply(True, "skipped")
        ctx.status("looking", "Checking that step...")
        app = f"{window.process} - {window.title}" if window else ""
        try:
            result = self.ai.verify_step(image, app, step.say, check["expect"], timeout=10.0)
        except Exception as exc:  # noqa: BLE001  (a slow or failed check must not trap the lesson)
            protocol.log(f"check step {index + 1}: vision failed ({exc})")
            return reply(True, "timeout")
        ctx.check()
        if result.done is None:
            return reply(True, "unsure")
        return reply(result.done, "vision", result.hint)

    def tutorial_stop(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        self.session = None
        return {"action": "none", "stopped": True}

    def debug_cursor(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        """Point at the mouse, measured in physical pixels by Python.

        If Little Guy lands exactly on your cursor at 100%, 125% and 150%
        scaling, the whole Python -> Electron coordinate chain is correct.
        """
        x, y = self.adapter.cursor_position()
        return {
            "action": "point_at",
            "target": {"units": "physical_px", "bounds": {"x": x - 8, "y": y - 8, "width": 16, "height": 16},
                       "label": "your cursor", "source": "debug"},
            "instruction": f"Your cursor is at {x}, {y} (physical px).",
        }

    def debug_elements(self, msg: dict[str, Any], ctx: RequestContext) -> dict[str, Any]:
        snap = self.locator.snapshot(ctx)
        sample = [{"name": e.name, "role": e.role, "bounds": e.rect.to_bounds()} for e in snap.elements[:400]]
        return {
            "action": "none",
            "window": snap.window.describe() if snap.window else None,
            "count": len(snap.elements),
            "elapsedMs": round(snap.elapsed_ms),
            "elements": sample,
        }

    def _describe_focus(self, area: Rect, ctx: RequestContext) -> dict[str, Any]:
        """Circle to ask without an AI: list what's inside the circle."""
        snap = self.locator.snapshot(ctx)
        names = [e.name for e in focus_elements(snap, area, limit=8)]
        if not names:
            return {"action": "say", "text": "I can't read anything in there without an AI key.", "answer": True}
        return {"action": "say", "answer": True,
                "text": "In that area I can see: " + ", ".join(names) + ".\n(Add an AI key so I can explain them.)"}

    # ----- helpers ------------------------------------------------------
    def _require_session(self) -> TutorialSession:
        if self.session is None:
            raise AgentError("no_tutorial", "We're not in a tutorial right now.")
        return self.session

    @staticmethod
    def _point(found: Found, **extra: Any) -> dict[str, Any]:
        payload: dict[str, Any] = {"action": "point_at", "target": found.to_target(), "instruction": found.instruction}
        if found.note:
            payload["note"] = found.note
        payload.update(extra)
        return payload

    def _run_step(self, ctx: RequestContext) -> dict[str, Any]:
        session = self._require_session()
        step = session.step
        info = session.info()
        mode = self.settings.get("tutorialMode", default="live-with-fallback")

        scripted_spec: dict[str, Any] | None = None
        if step.at:
            scripted_spec = {"at": step.at}
        elif step.screen:
            scripted_spec = {"screen": step.screen}

        # Live lookup unless we're in scripted mode and have coordinates.
        if step.find and not (mode == "scripted" and scripted_spec):
            try:
                found = self.locator.find(step.find, ctx, role=step.role)
                found.instruction = step.say
                return self._point(found, tutorial=info)
            except AgentError as exc:
                if exc.reason not in ("not_found", "off_window"):
                    raise
                scripted_spec = scripted_spec or step.fallback
                if not scripted_spec or mode == "live":
                    return {"action": "say", "text": f"{step.say} (I can't spot it on screen right now.)",
                            "tutorial": info, "missing": True}

        if scripted_spec:
            window = self.adapter.target_window()
            rect: Rect = scripted_rect(scripted_spec, window, step.size)
            return {
                "action": "point_at",
                "target": {"units": "physical_px", "bounds": rect.to_bounds(), "label": step.find or "here",
                           "source": "scripted"},
                "instruction": step.say,
                "tutorial": info,
            }

        return {"action": "say", "text": step.say, "tutorial": info}


def build_server(dpi_mode: str = "unknown", adapter: PlatformAdapter | None = None,
                 send: protocol.Sender = protocol.send) -> Server:
    load_dotenv(str(AGENT_DIR / ".env"))
    agent = Agent(adapter=adapter)
    parent = os.environ.get("LITTLE_GUY_PARENT_PID")
    agent.adapter.start(int(parent) if parent and parent.isdigit() else None)

    server = Server(
        max_workers=5,  # a click watcher, a confirm and a voice session can wait while new questions run
        handlers=agent.handlers(),
        notifications=agent.notifications(),
        send=send,
        ready_info={
            "version": __version__,
            "python": sys.version.split()[0],
            "adapter": agent.adapter.name,
            "dpi": dpi_mode,
            "ai": agent.ai.describe(),
            "voice": agent.voice.status,
        },
    )
    # Engine loads finish in the background; tell Electron when they do.
    agent.voice.on_status = lambda status: send({"type": "voice_status", "voice": status})
    # Listen for my name: he heard his name (Electron opens the panel and calls voice.listen
    # with "wake": true), and whether the listener is on, paused or off.
    agent.voice.on_wake = lambda ev: send({"type": "voice_wake", **ev})
    agent.voice.on_wake_status = lambda status: send({"type": "voice_wake_status", "status": status})
    server.agent = agent  # type: ignore[attr-defined]  (handy in tests and the CLI)
    return server
