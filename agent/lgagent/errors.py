from __future__ import annotations


class AgentError(Exception):
    """An expected failure that becomes an "error" reply.

    `reason` is a short machine-readable code Electron can react to
    (not_found, no_window, screen_changed, bad_request, ...). `message` is
    friendly text Little Guy can say out loud.
    """

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason
        self.message = message


class Cancelled(Exception):
    """Raised inside a handler when its request was cancelled."""
