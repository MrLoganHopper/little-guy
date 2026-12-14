"""Request loop: dispatch, worker threads, cancellation, terminal guarantee."""
from __future__ import annotations

import itertools
import json
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from . import protocol
from .errors import AgentError, Cancelled

Handler = Callable[[dict[str, Any], "RequestContext"], dict[str, Any]]
Notification = Callable[[dict[str, Any]], None]


class Approval:
    """The user's answer to a confirm question. Truthy only when they allowed it."""

    def __init__(self, approved: bool = False, remember: bool = False) -> None:
        self.approved = approved
        self.remember = approved and remember  # "Always allow"

    def __bool__(self) -> bool:
        return self.approved

    def __repr__(self) -> str:
        return f"Approval(approved={self.approved}, remember={self.remember})"


class RequestContext:
    """Passed to every handler. Lets it report status and notice cancellation."""

    def __init__(self, request_id: str, send: protocol.Sender, confirms: "ConfirmRegistry | None" = None) -> None:
        self.id = request_id
        self._send = send
        self._confirms = confirms
        self._cancel = threading.Event()
        self._finished = False
        self._lock = threading.Lock()

    # ----- for handlers -------------------------------------------------
    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    def check(self) -> None:
        """Call between slow steps. Raises Cancelled if the request was cancelled."""
        if self._cancel.is_set():
            raise Cancelled()

    def status(self, state: str, text: str | None = None) -> None:
        msg: dict[str, Any] = {"id": self.id, "type": "status", "state": state}
        if text:
            msg["text"] = text
        with self._lock:
            if not self._finished:
                self._send(msg)

    def event(self, kind: str, **fields: Any) -> None:
        """A streaming, non-terminal event for this request (voice levels, live text).

        Sent as {"id", "type": "voice", "event": kind, ...}; dropped after the
        request has finished, exactly like status().
        """
        msg: dict[str, Any] = {"id": self.id, "type": "voice", "event": kind, **fields}
        with self._lock:
            if not self._finished:
                self._send(msg)

    def confirm(self, text: str, timeout: float = 180.0, **details: Any) -> Approval:
        """Ask the user to approve something. Blocks until they answer.

        Returns a falsy Approval if they decline, don't answer in time, or the
        request is cancelled. Never assume yes. `.remember` is True when they
        chose "Always allow".
        """
        if self._confirms is None:
            return Approval()
        self.check()
        confirm_id, waiter = self._confirms.open()
        with self._lock:
            if self._finished:
                return Approval()
            self._send({"id": self.id, "type": "confirm", "confirmId": confirm_id, "text": text, **details})
        deadline = time.monotonic() + timeout
        try:
            while time.monotonic() < deadline:
                if waiter.event.wait(0.2):
                    return Approval(bool(waiter.approved), bool(waiter.remember))
                if self._cancel.is_set():
                    raise Cancelled()
            return Approval()
        finally:
            self._confirms.close(confirm_id)

    # ----- for the server -----------------------------------------------
    def _finish(self, msg: dict[str, Any]) -> bool:
        with self._lock:
            if self._finished:
                return False
            self._finished = True
            self._send(msg)
            return True

    def finish_result(self, payload: dict[str, Any]) -> None:
        self._finish({"id": self.id, "type": "result", **payload})

    def finish_error(self, reason: str, message: str) -> None:
        self._finish({"id": self.id, "type": "error", "reason": reason, "message": message})

    def cancel(self) -> None:
        self._cancel.set()
        self._finish({"id": self.id, "type": "cancelled"})


class _Waiter:
    def __init__(self) -> None:
        self.event = threading.Event()
        self.approved = False
        self.remember = False


class ConfirmRegistry:
    """Pending "are you sure?" questions, answered by confirm.reply messages."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._pending: dict[str, _Waiter] = {}
        self._ids = itertools.count(1)

    def open(self) -> tuple[str, _Waiter]:
        with self._lock:
            cid = f"c{next(self._ids)}"
            waiter = _Waiter()
            self._pending[cid] = waiter
            return cid, waiter

    def answer(self, confirm_id: str, approved: bool, remember: bool = False) -> None:
        with self._lock:
            waiter = self._pending.get(confirm_id)
        if waiter:
            waiter.approved = approved is True
            waiter.remember = remember is True
            waiter.event.set()

    def close(self, confirm_id: str) -> None:
        with self._lock:
            self._pending.pop(confirm_id, None)


class Server:
    def __init__(
        self,
        handlers: dict[str, Handler],
        notifications: dict[str, Notification] | None = None,
        send: protocol.Sender = protocol.send,
        max_workers: int = 2,
        ready_info: dict[str, Any] | None = None,
    ) -> None:
        self.handlers = handlers
        self.notifications = notifications or {}
        self.send = send
        self.ready_info = ready_info or {}
        self.executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="lg-worker")
        self.active: dict[str, RequestContext] = {}
        self._lock = threading.Lock()
        self.confirms = ConfirmRegistry()

    def announce_ready(self) -> None:
        self.send({"type": "ready", **self.ready_info})

    def handle_line(self, line: str) -> None:
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            protocol.log("ignoring non-JSON line:", line[:200])
            return
        if not isinstance(msg, dict):
            protocol.log("ignoring non-object message")
            return

        mtype = msg.get("type")
        rid = msg.get("id")

        # Notifications have no id and get no reply.
        if mtype == "cancel":
            self.cancel(str(msg.get("target", "")))
            return
        if mtype == "confirm.reply":
            self.confirms.answer(str(msg.get("confirmId", "")), msg.get("approved") is True,
                                 msg.get("remember") is True)
            return
        if mtype in self.notifications:
            try:
                self.notifications[mtype](msg)
            except Exception:  # noqa: BLE001
                protocol.log(f"notification {mtype} failed:\n{traceback.format_exc()}")
            return

        if not isinstance(rid, str) or not rid:
            protocol.log(f"request of type {mtype!r} has no id; ignoring")
            return

        ctx = RequestContext(rid, self.send, self.confirms)
        handler = self.handlers.get(str(mtype))
        if handler is None:
            ctx.finish_error("unknown_type", f"I don't know how to handle {mtype!r}.")
            return

        with self._lock:
            self.active[rid] = ctx
        self.executor.submit(self._run, handler, msg, ctx)

    def _run(self, handler: Handler, msg: dict[str, Any], ctx: RequestContext) -> None:
        try:
            ctx.check()
            payload = handler(msg, ctx)
            ctx.check()
            ctx.finish_result(payload or {"action": "none"})
        except Cancelled:
            ctx.cancel()
        except AgentError as exc:
            ctx.finish_error(exc.reason, exc.message)
        except Exception as exc:  # noqa: BLE001 - every request must end
            protocol.log(f"handler {msg.get('type')} crashed:\n{traceback.format_exc()}")
            ctx.finish_error("internal", f"Something broke on my side: {exc}")
        finally:
            with self._lock:
                self.active.pop(ctx.id, None)

    def cancel(self, request_id: str) -> None:
        with self._lock:
            ctx = self.active.get(request_id)
        if ctx is not None:
            ctx.cancel()

    def shutdown(self) -> None:
        with self._lock:
            contexts = list(self.active.values())
        for ctx in contexts:
            ctx.cancel()
        self.executor.shutdown(wait=False, cancel_futures=True)
