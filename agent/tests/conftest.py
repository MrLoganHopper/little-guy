import os
import sys
from pathlib import Path

import pytest

os.environ["LITTLE_GUY_ADAPTER"] = "mock"
os.environ.pop("ANTHROPIC_API_KEY", None)  # tests never call the real API
os.environ.pop("OPENAI_API_KEY", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


@pytest.fixture(autouse=True)
def isolated_chatgpt_store(tmp_path, monkeypatch):
    """Never read or write the real ChatGPT sign-in (agent/.chatgpt) in tests."""
    from lgagent import chatgpt_auth

    monkeypatch.setattr(chatgpt_auth, "STORE", tmp_path / ".chatgpt")
    monkeypatch.setattr(chatgpt_auth, "_models_cache", (0.0, []))


@pytest.fixture(autouse=True)
def isolated_permissions(tmp_path, monkeypatch):
    """Never read or write the real customize/permissions.jsonc in tests."""
    from lgagent import app

    monkeypatch.setattr(app, "DEFAULT_PERMISSIONS", tmp_path / "permissions.jsonc")


@pytest.fixture(autouse=True)
def no_real_speech_engines(monkeypatch):
    """App tests never load real speech models (they take seconds and both CPU cores).

    Voice tests use the fake engine; test_voice_engines checks the real ones on purpose.
    """
    from lgagent.voice import engines

    monkeypatch.setattr(engines, "_importable", lambda module: False)
