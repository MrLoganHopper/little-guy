"""Speech engine choice, vocabulary fixes, and (when installed) the real sherpa-onnx models."""
import importlib.util

import pytest

from lgagent.errors import AgentError
from lgagent.voice import engines
from lgagent.voice.capture import silence, tone
from lgagent.voice.engines import SHERPA_MODELS, MODELS_DIR, fix_vocabulary

V = ["Little Guy", "Figma", "Blender", "File Explorer", "Brightspace", "Word"]


@pytest.mark.parametrize("heard, fixed", [
    ("Where is the bright-faced calendar?", "Where is the Brightspace calendar?"),
    ("where are my downloads in file explore", "where are my downloads in File Explorer"),
    ("how do I add a frame in figma?", "how do I add a frame in Figma?"),
    ("Where is the render button in blender?", "Where is the render button in Blender?"),
    ("what is little guy", "what is Little Guy"),
    ("Fig ma", "Figma"),
    # never swallow neighbours or invent names
    ("is this the right space", "is this the right space"),
    ("where is the brightness slider", "where is the brightness slider"),
    ("open the file", "open the file"),
    ("how do I change the font size in word", "how do I change the font size in Word"),
])
def test_fix_vocabulary(heard, fixed):
    assert fix_vocabulary(heard, V) == fixed


def test_auto_prefers_sherpa_then_moonshine_then_faster_whisper(monkeypatch):
    installed = set()
    monkeypatch.setattr(engines, "_importable", lambda m: m in installed)
    with pytest.raises(AgentError) as err:
        engines.create_engine({})
    assert err.value.reason == "stt_unavailable"
    installed.add("faster_whisper")
    assert isinstance(engines.create_engine({}), engines.FasterWhisperEngine)
    installed.add("moonshine_voice")
    assert isinstance(engines.create_engine({}), engines.MoonshineEngine)
    installed.add("sherpa_onnx")
    e = engines.create_engine({})
    assert isinstance(e, engines.SherpaEngine) and e.final_model == "moonshine-base-en"
    assert engines.create_engine({"finalModel": "none"}).final_model == ""
    assert isinstance(engines.create_engine({"engine": "openai"}), engines.OpenAIBatchEngine)  # never picked by auto


def _models_ready():
    if importlib.util.find_spec("sherpa_onnx") is None:
        return False
    return all((MODELS_DIR / SHERPA_MODELS[m]["dir"] / f).is_file()
               for m in ("zipformer-en-2023-06-26", "moonshine-base-en") for f in SHERPA_MODELS[m]["files"].values())


@pytest.mark.skipif(not _models_ready(), reason="sherpa-onnx or its models not installed (run setup.bat)")
def test_real_sherpa_models_load_and_stay_quiet_on_non_speech():
    e = engines.SherpaEngine()
    e.load()
    e.begin(V)
    for chunk in (silence(0.5), tone(0.5, db=-30), silence(0.5)):
        for i in range(0, len(chunk), 3200):
            e.feed(chunk[i:i + 3200])
            e.partial()
    text = e.finish()
    assert isinstance(text, str) and len(text.split()) <= 2  # a hum is not a sentence
    assert e._audio == bytearray()  # the utterance's audio is dropped after finishing
