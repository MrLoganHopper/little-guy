"""Agent settings. Electron sends the `agent` section of
customize/settings.jsonc in a "configure" message at startup and whenever
the file changes. These defaults apply until then.
"""
from __future__ import annotations

import copy
import threading
from typing import Any

DEFAULTS: dict[str, Any] = {
    "tutorialMode": "live-with-fallback",  # "live" | "scripted" | "live-with-fallback"
    "tutorialsDir": None,
    "matching": {
        "confidentScore": 0.62,  # at or above this, point without asking the AI
        "minScore": 0.40,  # below this, a match is too weak to use at all
        "maxElements": 4000,
    },
    "ai": {
        "enabled": True,  # only used when an API key is present in agent/.env
        "provider": "auto",  # "auto" (ChatGPT plan if signed in, then API keys) | "chatgpt" | "anthropic" | "openai"
        "anthropicModel": "claude-sonnet-5-5",
        "openaiModel": "gpt-6.1-terra",
        "chatgptModel": "",  # empty = first model your ChatGPT plan offers
        "vision": True,
        "maxImageEdge": 1568,
        "timeoutSeconds": 40,
    },
    "assistant": {
        "enabled": True,  # answer questions with context + connections (needs an API key)
        "maxSteps": 8,  # tool rounds before giving up
        "maxTokens": 1200,
        "memoryMinutes": 30,  # forget the conversation after this long without a question
        "drawing": True,  # let the AI circle things on screen and sketch diagrams
        "summaryItemsPerSource": 3,  # day summaries: items per source before "+N more"
    },
    "voice": {  # Electron sends "voice" > "recognition" from settings.jsonc (plus "enabled")
        "enabled": True,
        "engine": "auto",  # "auto" (first local engine installed) | "sherpa" | "moonshine" | "faster-whisper" | "openai"
        "model": "",  # empty = the engine's recommended English model
        "finalModel": "moonshine-base-en",  # sherpa: accurate re-read on release ("none" to skip)
        "language": "en",
        "vocabulary": ["Little Guy", "Figma", "Blender", "File Explorer", "Brightspace"],
    },
    "contextFile": None,  # customize/context.md (Electron sends the path)
    "connectionsFile": None,  # customize/connections.jsonc
}


def deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(base)
    for key, value in (override or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = deep_merge(out[key], value)
        else:
            out[key] = value
    return out


class Settings:
    def __init__(self) -> None:
        self._data = copy.deepcopy(DEFAULTS)
        self._lock = threading.Lock()

    def update(self, override: dict[str, Any]) -> None:
        with self._lock:
            self._data = deep_merge(DEFAULTS, override)

    def get(self, *path: str, default: Any = None) -> Any:
        with self._lock:
            node: Any = self._data
            for key in path:
                if not isinstance(node, dict) or key not in node:
                    return default
                node = node[key]
            return copy.deepcopy(node)
