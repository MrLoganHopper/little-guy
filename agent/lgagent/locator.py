"""Finds the control a question is about.

Fallback chain (cheapest and most reliable first):
  1. Accessibility tree + fuzzy matching          (no AI, ~50-300 ms)
  2. AI picks from numbered accessibility elements (text only)
  3. AI looks at a screenshot with numbered marks  (vision)
  4. Weak accessibility match, flagged as a guess
  5. "not_found" error so Little Guy can ask for help
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from . import matching
from .ai import AIClient
from .errors import AgentError
from .platform.base import Element, PlatformAdapter, Rect, Snapshot, WindowInfo
from .protocol import log
from .server import RequestContext


@dataclass
class Found:
    rect: Rect
    label: str
    role: str
    source: str  # accessibility | ai-pick | vision
    score: float | None
    instruction: str
    window: WindowInfo
    note: str | None = None

    def to_target(self) -> dict[str, Any]:
        target: dict[str, Any] = {
            "units": "physical_px",
            "bounds": self.rect.to_bounds(),
            "label": self.label,
            "source": self.source,
            "role": self.role,
        }
        if self.score is not None:
            target["score"] = round(self.score, 3)
        return target


def default_instruction(label: str, role: str) -> str:
    if role in ("EditControl", "ComboBoxControl"):
        return f"Click in {label} and type."
    if role in ("TabItemControl",):
        return f"Open the {label} tab."
    if role in ("ListItemControl", "TreeItemControl"):
        return f"Click {label}."
    return f"Click {label}."


class Locator:
    def __init__(self, adapter: PlatformAdapter, ai: AIClient, settings: Any) -> None:
        self.adapter = adapter
        self.ai = ai
        self.settings = settings

    def snapshot(self, ctx: RequestContext) -> Snapshot:
        ctx.status("searching")
        snap = self.adapter.snapshot(limit=int(self.settings.get("matching", "maxElements", default=4000)))
        ctx.check()
        if snap.window is None:
            raise AgentError("no_window", "I can't tell which app you're using. Click on it, then ask me again.")
        log(f"snapshot: {len(snap.elements)} elements in {snap.elapsed_ms:.0f} ms "
            f"from {snap.window.process} {snap.window.title!r}")
        return snap

    def find(self, question: str, ctx: RequestContext, role: str | None = None,
             snap: Snapshot | None = None, confident_only: bool = False) -> Found | None:
        """Find a control. With confident_only, return None instead of asking
        the AI or settling for a weak match (used as a fast path)."""
        snap = snap or self.snapshot(ctx)
        window = snap.window
        assert window is not None

        query = matching.parse_query(question, role)
        ranked = matching.rank(query, snap.elements)
        confident = float(self.settings.get("matching", "confidentScore", default=0.62))
        minimum = float(self.settings.get("matching", "minScore", default=0.40))
        best = ranked[0] if ranked else None

        # 1. Strong accessibility match
        if best and best.score >= confident:
            return self._validated(self._from_element(best.element, "accessibility", best.score, window), ctx)
        if confident_only:
            return None

        # 2 + 3. Ask the AI
        if self.ai.available:
            found = self._ask_ai(question, snap, ranked, ctx)
            if found:
                return self._validated(found, ctx)

        # 4. Weak match is better than nothing, but say so
        if best and best.score >= minimum:
            found = self._from_element(best.element, "accessibility", best.score, window)
            found.note = "guess"
            return self._validated(found, ctx)

        hint = "" if self.ai.available else " (Tip: add an API key so I can look at the screen too.)"
        raise AgentError("not_found", f"I looked all over {window.process or 'this window'}.{hint}")

    # ------------------------------------------------------------------
    def _from_element(self, el: Element, source: str, score: float | None, window: WindowInfo,
                      instruction: str | None = None) -> Found:
        return Found(el.rect, el.name, el.role, source, score,
                     instruction or default_instruction(el.name, el.role), window)

    def _ask_ai(self, question: str, snap: Snapshot, ranked: list[matching.Candidate],
                ctx: RequestContext) -> Found | None:
        window = snap.window
        assert window is not None
        app = window.process or window.title

        # Text pick: prefer the ranked shortlist, padded with other actionable controls.
        shortlist = [c.element for c in ranked[:25]]
        seen = {id(e) for e in shortlist}
        for el in snap.elements:
            if len(shortlist) >= 60:
                break
            if id(el) not in seen and el.role in matching.ACTIONABLE:
                shortlist.append(el)
                seen.add(id(el))

        if shortlist:
            ctx.status("thinking")
            try:
                pick = self.ai.pick_candidate(question, app, shortlist)
            except Exception as exc:  # noqa: BLE001
                log("AI pick failed:", exc)
                pick = None
            ctx.check()
            if pick and pick.index is not None:
                el = shortlist[pick.index]
                return self._from_element(el, "ai-pick", None, window, pick.instruction)

        if not self.settings.get("ai", "vision", default=True):
            return None

        ctx.status("looking")
        image = self.adapter.capture(window.rect)
        ctx.check()
        if image is None:
            return None
        marks = [e for e in snap.elements if e.role in matching.ACTIONABLE][:80]
        try:
            hit = self.ai.locate_visual(question, app, image, window.rect, marks)
        except Exception as exc:  # noqa: BLE001
            log("AI vision failed:", exc)
            return None
        ctx.check()
        if hit is None:
            return None
        return Found(hit.rect, hit.label, "VisualTarget", "vision", None,
                     hit.instruction or f"Click {hit.label}.", window)

    def _validated(self, found: Found, ctx: RequestContext) -> Found:
        """Make sure the screen still looks like it did when we searched."""
        ctx.check()
        win = found.window
        cx, cy = found.rect.center
        if not win.rect.contains_point(cx, cy):
            raise AgentError("off_window", f"I found {found.label}, but it's outside the window.")
        if not self.adapter.window_unchanged(win):
            raise AgentError("screen_changed", "The window moved while I was looking. Ask me again?")
        return found
