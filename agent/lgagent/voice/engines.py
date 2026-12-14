"""Speech-to-text engines behind one small interface.

Every engine is loaded once (load() can take seconds and may download a
model the first time) and then runs one session at a time:

    engine.begin(vocabulary)      # new utterance
    engine.feed(pcm16)            # 16 kHz mono int16 bytes, any amount
    engine.partial()              # (stable, tail) when the live text changed, else None
    engine.finish()               # the final transcript ("" if nothing was heard)
    engine.abort()                # throw the utterance away

Local engines keep audio on this computer (SPEC D-1). "auto" tries
sherpa-onnx first (it has builds for Windows on ARM as well as x64), then
Moonshine, then faster-whisper (both x64 only). The OpenAI engine is
opt-in only: it is never picked by "auto".
"""
from __future__ import annotations

import io
import json
import os
import re
import threading
import urllib.request
import uuid
import wave
from pathlib import Path
from typing import Any

from ..errors import AgentError
from ..protocol import log
from . import levels

SAMPLE_RATE = 16000


class SpeechEngine:
    name = "none"
    streaming = False

    def load(self) -> None:  # heavy setup, called once (in the background)
        pass

    def begin(self, vocabulary: list[str]) -> None:
        raise NotImplementedError

    def feed(self, pcm16: bytes) -> None:
        raise NotImplementedError

    def partial(self) -> tuple[str, str] | None:
        return None

    def finish(self) -> str:
        raise NotImplementedError

    def abort(self) -> None:
        pass

    def transcribe(self, pcm16: bytes) -> str | None:
        """Accurate one-shot transcript of a short clip, or None if this engine can't.

        The wake-word listener uses it to double-check that you said a wake word.
        """
        return None


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


# ---------------------------------------------------------------------------
class MoonshineEngine(SpeechEngine):
    """Moonshine Voice streaming models (pip install moonshine-voice). True live partials."""

    streaming = True

    def __init__(self, model: str = "small-streaming", language: str = "en") -> None:
        self.model = model or "small-streaming"
        self.language = language or "en"
        self.name = f"moonshine-{self.model}"
        self._transcriber: Any = None
        self._stream: Any = None
        self._lines: dict[int, tuple[float, str, bool]] = {}
        self._last: tuple[str, str] | None = None

    def load(self) -> None:
        import moonshine_voice as mv

        arch = mv.string_to_model_arch(self.model)
        path, arch = mv.get_model_for_language(self.language, arch)
        self._transcriber = mv.Transcriber(model_path=path, model_arch=arch, update_interval=0.5)

    def begin(self, vocabulary: list[str]) -> None:
        if self._transcriber is None:
            self.load()
        terms = [t for t in (v.strip() for v in vocabulary) if t and "," not in t]
        try:
            self._transcriber.set_keyterms(terms or None)
        except Exception as exc:  # noqa: BLE001 - biasing is a nice-to-have
            log("moonshine keyterms not applied:", exc)
        self._lines = {}
        self._last = None
        self._stream = self._transcriber.create_stream(update_interval=0.5)
        self._stream.add_listener(self._on_event)
        self._stream.start()

    def _on_event(self, event: Any) -> None:
        line = getattr(event, "line", None)
        if line is not None:
            self._lines[int(line.line_id)] = (float(line.start_time), _clean(line.text), bool(line.is_complete))

    def feed(self, pcm16: bytes) -> None:
        if self._stream is not None:
            self._stream.add_audio(levels.to_float(pcm16), SAMPLE_RATE)

    def partial(self) -> tuple[str, str] | None:
        ordered = sorted(self._lines.values())
        stable = " ".join(text for _, text, done in ordered if done and text)
        tail = " ".join(text for _, text, done in ordered if not done and text)
        current = (stable, (" " + tail) if stable and tail else tail)
        if current == self._last or not (stable or tail):
            return None
        self._last = current
        return current

    def finish(self) -> str:
        stream, self._stream = self._stream, None
        if stream is None:
            return ""
        try:
            transcript = stream.stop()
            if transcript is not None:
                for line in transcript.lines:
                    self._lines[int(line.line_id)] = (float(line.start_time), _clean(line.text), True)
        finally:
            try:
                stream.close()
            except Exception:  # noqa: BLE001
                pass
        text = " ".join(t for _, t, _ in sorted(self._lines.values()) if t)
        self._lines = {}
        return _clean(text)

    def abort(self) -> None:
        stream, self._stream = self._stream, None
        self._lines = {}
        if stream is not None:
            try:
                stream.close()
            except Exception:  # noqa: BLE001
                pass


# ---------------------------------------------------------------------------
MODELS_DIR = Path(__file__).resolve().parents[2] / "models"  # agent/models (git-ignored)
DATA_DIR = Path(__file__).resolve().parent / "data"

SHERPA_MODELS = {
    # English streaming Zipformer (int8, ~71 MB on disk). Live words, runs on
    # Windows x64 and Windows on ARM. Only the int8 files are kept.
    "zipformer-en-2023-06-26": {
        "dir": "sherpa-onnx-streaming-zipformer-en-2023-06-26",
        "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
               "sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2",
        "files": {
            "encoder": "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx",
            "decoder": "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx",
            "joiner": "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx",
            "tokens": "tokens.txt",
        },
        "bpe_vocab": "zipformer-en-2023-06-26.bpe.vocab",  # shipped in lgagent/voice/data
    },
    # Moonshine base (int8, ~290 MB). Re-reads the whole sentence when you let
    # go: much better with names like Figma or File Explorer. Adds punctuation.
    "moonshine-base-en": {
        "dir": "sherpa-onnx-moonshine-base-en-int8",
        "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
               "sherpa-onnx-moonshine-base-en-int8.tar.bz2",
        "files": {
            "preprocessor": "preprocess.onnx",
            "encoder": "encode.int8.onnx",
            "uncached_decoder": "uncached_decode.int8.onnx",
            "cached_decoder": "cached_decode.int8.onnx",
            "tokens": "tokens.txt",
        },
    },
    # Smaller and faster, less accurate (~125 MB).
    "moonshine-tiny-en": {
        "dir": "sherpa-onnx-moonshine-tiny-en-int8",
        "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
               "sherpa-onnx-moonshine-tiny-en-int8.tar.bz2",
        "files": {
            "preprocessor": "preprocess.onnx",
            "encoder": "encode.int8.onnx",
            "uncached_decoder": "uncached_decode.int8.onnx",
            "cached_decoder": "cached_decode.int8.onnx",
            "tokens": "tokens.txt",
        },
    },
}

STREAMING_DEFAULT = "zipformer-en-2023-06-26"
FINAL_DEFAULT = "moonshine-base-en"


def fix_vocabulary(text: str, vocabulary: list[str], threshold: float = 0.8) -> str:
    """Snap near-misses of names you expect to say onto the right spelling.

    "bright-faced calendar" -> "Brightspace calendar", "file explore" -> "File
    Explorer", "figma" -> "Figma". Compares runs of 1-3 words (spaces and
    hyphens ignored) to each vocabulary term; only terms of 5+ letters are
    fuzzy-matched, shorter ones (Word, PDF) only get their casing fixed.
    """
    import difflib

    def squash(t: str) -> str:
        return re.sub(r"[^a-z0-9]", "", t.lower())

    tokens = re.findall(r"\S+", text)
    for term in sorted({v.strip() for v in vocabulary if v and v.strip()}, key=len, reverse=True):
        target = squash(term)
        if len(target) < 5:
            continue
        i = 0
        while i < len(tokens):
            best = None
            for n in (3, 2, 1):
                if i + n > len(tokens):
                    continue
                cand = squash(" ".join(tokens[i:i + n]))
                # Conservative: the run must start like the name ("bright-faced" ~ Brightspace)
                # so neighbouring words ("in blender", "right space") are never swallowed.
                if not cand or cand[:2] != target[:2] or abs(len(cand) - len(target)) > max(2, len(target) // 3):
                    continue
                score = difflib.SequenceMatcher(None, cand, target).ratio()
                if score >= threshold and (best is None or score > best[0]):
                    best = (score, n)
            if best:
                n = best[1]
                tail = re.sub(r"^.*?([^A-Za-z0-9]*)$", r"\1", tokens[i + n - 1])  # keep "?" "." etc
                tokens[i:i + n] = [term + tail]
            i += 1
    out = " ".join(tokens)
    for term in sorted(vocabulary, key=len, reverse=True):  # casing for exact matches
        if term.strip():
            out = re.sub(rf"(?i)\b{re.escape(term.strip())}\b", term.strip(), out)
    return out


def download_sherpa_model(name: str, progress: Any = print) -> Path:
    """Fetch and unpack a sherpa-onnx model into agent/models (stdlib only)."""
    import tarfile
    import tempfile

    spec = SHERPA_MODELS[name]
    folder = MODELS_DIR / spec["dir"]
    wanted = set(spec["files"].values())
    if all((folder / f).is_file() for f in wanted):
        return folder
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "model.tar.bz2"
        progress(f"Downloading {spec['url'].rsplit('/', 1)[-1]} (about 300 MB, one time only)...")
        with urllib.request.urlopen(spec["url"], timeout=60) as resp, open(archive, "wb") as out:
            total = int(resp.headers.get("Content-Length") or 0)
            done, next_report = 0, 0.0
            while True:
                chunk = resp.read(1 << 20)
                if not chunk:
                    break
                out.write(chunk)
                done += len(chunk)
                if total and done / total >= next_report:
                    progress(f"  {int(100 * done / total)}%")
                    next_report += 0.1
        progress("Unpacking the files Little Guy needs...")
        with tarfile.open(archive, "r:bz2") as tar:
            for member in tar:
                base = member.name.rsplit("/", 1)[-1]
                if member.isfile() and base in wanted:
                    src = tar.extractfile(member)
                    if src is not None:
                        (folder / base).write_bytes(src.read())
    missing = [f for f in wanted if not (folder / f).is_file()]
    if missing:
        raise AgentError("stt_unavailable", f"The speech model download was incomplete (missing {missing}).")
    return folder


class SherpaEngine(SpeechEngine):
    """sherpa-onnx streaming Zipformer (pip install sherpa-onnx). True live partials,
    vocabulary boosting ("hotwords"), and wheels for Windows on ARM as well as x64."""

    streaming = True

    def __init__(self, model: str = STREAMING_DEFAULT, final_model: str = FINAL_DEFAULT, threads: int = 2) -> None:
        self.model = model if model in SHERPA_MODELS and "zipformer" in model else STREAMING_DEFAULT
        self.final_model = final_model if final_model in SHERPA_MODELS and "moonshine" in final_model else ""
        self.name = f"sherpa-{self.model}" + (f"+{self.final_model}" if self.final_model else "")
        self.threads = threads
        self._rec: Any = None
        self._final: Any = None
        self._stream: Any = None
        self._hotwords = False
        self._vocab: list[str] = []
        self._last: tuple[str, str] | None = None
        self._audio = bytearray()  # this utterance only, for the final re-read; dropped after
        self._final_lock = threading.Lock()  # sessions and the name listener share the final model

    def load(self) -> None:
        import sherpa_onnx

        for name in [self.model] + ([self.final_model] if self.final_model else []):
            spec = SHERPA_MODELS[name]
            if not all((MODELS_DIR / spec["dir"] / f).is_file() for f in spec["files"].values()):
                download_sherpa_model(name, progress=lambda m: log("voice:", m))
        if self.final_model:
            spec = SHERPA_MODELS[self.final_model]
            g = {k: str(MODELS_DIR / spec["dir"] / v) for k, v in spec["files"].items()}
            self._final = sherpa_onnx.OfflineRecognizer.from_moonshine(
                preprocessor=g["preprocessor"], encoder=g["encoder"], uncached_decoder=g["uncached_decoder"],
                cached_decoder=g["cached_decoder"], tokens=g["tokens"], num_threads=self.threads)
        spec = SHERPA_MODELS[self.model]
        folder = MODELS_DIR / spec["dir"]
        f = {k: str(folder / v) for k, v in spec["files"].items()}
        common = dict(tokens=f["tokens"], encoder=f["encoder"], decoder=f["decoder"], joiner=f["joiner"],
                      num_threads=self.threads, sample_rate=SAMPLE_RATE, feature_dim=80)
        vocab = DATA_DIR / spec["bpe_vocab"]
        try:
            # Beam search with hotwords: biases toward app names you expect to say.
            self._rec = sherpa_onnx.OnlineRecognizer.from_transducer(
                **common, decoding_method="modified_beam_search", max_active_paths=4,
                modeling_unit="bpe", bpe_vocab=str(vocab), hotwords_score=2.0)
            self._hotwords = vocab.is_file()
        except Exception as exc:  # noqa: BLE001 - fall back to plain greedy decoding
            log("voice: hotwords unavailable, using plain decoding:", exc)
            self._rec = sherpa_onnx.OnlineRecognizer.from_transducer(**common, decoding_method="greedy_search")
            self._hotwords = False

    def begin(self, vocabulary: list[str]) -> None:
        if self._rec is None:
            self.load()
        self._vocab = [v.strip() for v in vocabulary if v and v.strip()]
        self._last = None
        self._audio = bytearray()
        if self._hotwords and self._vocab:
            words = "\n".join(re.sub(r"[^A-Za-z0-9' ]", " ", v).upper().strip() for v in self._vocab)
            try:
                self._stream = self._rec.create_stream(hotwords=words)
                return
            except Exception as exc:  # noqa: BLE001
                log("voice: hotwords not applied:", exc)
        self._stream = self._rec.create_stream()

    def feed(self, pcm16: bytes) -> None:
        import numpy as np

        if self._stream is None:
            return
        if self._final is not None:
            self._audio += pcm16
        samples = np.frombuffer(pcm16, dtype=np.int16).astype(np.float32) / 32768.0
        self._stream.accept_waveform(SAMPLE_RATE, samples)
        while self._rec.is_ready(self._stream):
            self._rec.decode_stream(self._stream)

    def _text(self) -> str:
        raw = self._rec.get_result(self._stream) if self._stream is not None else ""
        return self.pretty(raw)

    def pretty(self, raw: str) -> str:
        """The model speaks in CAPITALS: make it read like typing, keeping app names' casing."""
        text = _clean(str(raw)).lower()
        text = re.sub(r"\bi\b", "I", text)
        return fix_vocabulary(text, self._vocab)

    def partial(self) -> tuple[str, str] | None:
        words = self._text().split()
        if not words:
            return None
        current = (" ".join(words[:-1]), (" " if len(words) > 1 else "") + words[-1])
        if current == self._last:
            return None
        self._last = current
        return current

    def finish(self) -> str:
        import numpy as np

        if self._stream is None:
            return ""
        # A little silence lets the model commit the last word.
        self._stream.accept_waveform(SAMPLE_RATE, np.zeros(int(0.3 * SAMPLE_RATE), dtype=np.float32))
        self._stream.input_finished()
        while self._rec.is_ready(self._stream):
            self._rec.decode_stream(self._stream)
        live = self._text()
        self._stream = None
        audio, self._audio = bytes(self._audio), bytearray()
        if self._final is None or not audio:
            return live
        try:
            # The accurate re-read of the whole sentence (about 0.1-0.2 s).
            text = self._decode_final(audio)
        except Exception as exc:  # noqa: BLE001 - the live text is still a fine answer
            log("voice: final re-read failed, using the live text:", exc)
            return live
        return fix_vocabulary(text, self._vocab) if text else live

    def abort(self) -> None:
        self._stream = None
        self._audio = bytearray()

    def _decode_final(self, pcm16: bytes) -> str:
        import numpy as np

        with self._final_lock:
            stream = self._final.create_stream()
            stream.accept_waveform(SAMPLE_RATE, np.frombuffer(pcm16, dtype=np.int16).astype(np.float32) / 32768.0)
            self._final.decode_stream(stream)
            return _clean(stream.result.text)

    def transcribe(self, pcm16: bytes) -> str | None:
        if self._final is None or not pcm16:
            return None
        return self._decode_final(pcm16)


# ---------------------------------------------------------------------------
class FasterWhisperEngine(SpeechEngine):
    """faster-whisper, decoded once on release. No live partials (SPEC FR-L4 fallback)."""

    streaming = False

    def __init__(self, model: str = "base.en", language: str = "en") -> None:
        self.model = model or "base.en"
        self.language = (language or "en").split("-")[0]
        self.name = f"faster-whisper-{self.model}"
        self._model: Any = None
        self._buf = bytearray()
        self._prompt = ""

    def load(self) -> None:
        from faster_whisper import WhisperModel

        self._model = WhisperModel(self.model, device="cpu", compute_type="int8")

    def begin(self, vocabulary: list[str]) -> None:
        if self._model is None:
            self.load()
        self._buf = bytearray()
        names = ", ".join(v for v in vocabulary if v)
        self._prompt = f"Questions about using apps on a Windows computer, such as {names}." if names else ""

    def feed(self, pcm16: bytes) -> None:
        self._buf += pcm16

    def finish(self) -> str:
        import numpy as np

        audio = np.frombuffer(bytes(self._buf), dtype=np.int16).astype(np.float32) / 32768.0
        self._buf = bytearray()
        if audio.size == 0:
            return ""
        segments, _info = self._model.transcribe(audio, language=self.language, beam_size=1, vad_filter=True,
                                                 initial_prompt=self._prompt or None)
        return _clean(" ".join(s.text for s in segments))

    def abort(self) -> None:
        self._buf = bytearray()


# ---------------------------------------------------------------------------
class OpenAIBatchEngine(SpeechEngine):
    """Opt-in cloud engine: one upload to OpenAI's transcription endpoint on release.

    Sends audio off this computer, so it is only used when settings say
    "engine": "openai" and OPENAI_API_KEY is set (SPEC O-8, FR-P7).
    """

    streaming = False
    cloud = True
    URL = "https://api.openai.com/v1/audio/transcriptions"

    def __init__(self, model: str = "gpt-transcribe", language: str = "en", timeout: float = 8.0) -> None:
        self.model = model or "gpt-transcribe"
        self.language = (language or "en").split("-")[0]
        self.name = f"openai-{self.model}"
        self.timeout = timeout
        self._buf = bytearray()
        self._prompt = ""

    def load(self) -> None:
        if not os.environ.get("OPENAI_API_KEY"):
            raise AgentError("stt_unavailable", "The OpenAI voice engine needs OPENAI_API_KEY in agent/.env.")

    def begin(self, vocabulary: list[str]) -> None:
        self._buf = bytearray()
        self._prompt = ", ".join(v for v in vocabulary if v)

    def feed(self, pcm16: bytes) -> None:
        self._buf += pcm16

    def finish(self) -> str:
        wav = io.BytesIO()
        with wave.open(wav, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(SAMPLE_RATE)
            w.writeframes(bytes(self._buf))
        self._buf = bytearray()
        boundary = uuid.uuid4().hex
        fields = {"model": self.model, "language": self.language, "response_format": "json"}
        if self._prompt:
            fields["prompt"] = self._prompt
        body = bytearray()
        for key, value in fields.items():
            body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n".encode()
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n"
                 "Content-Type: audio/wav\r\n\r\n").encode()
        body += wav.getvalue() + f"\r\n--{boundary}--\r\n".encode()
        req = urllib.request.Request(self.URL, data=bytes(body), method="POST", headers={
            "Authorization": f"Bearer {os.environ.get('OPENAI_API_KEY', '')}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        })
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return _clean(json.loads(resp.read().decode("utf-8")).get("text", ""))
        except Exception as exc:  # noqa: BLE001
            raise AgentError("stt_failed", f"The cloud transcription failed ({exc}).") from exc

    def abort(self) -> None:
        self._buf = bytearray()


# ---------------------------------------------------------------------------
class FakeEngine(SpeechEngine):
    """Scripted engine for tests: partials appear as audio arrives, then a fixed final."""

    def __init__(self, final: str = "where is the sort button", partials: list[tuple[str, str]] | None = None,
                 every_bytes: int = 6400, streaming: bool = True, fail: AgentError | None = None) -> None:
        self.name = "fake"
        self.streaming = streaming
        self.final = final
        self.partials = list(partials if partials is not None else [("", "where is"), ("where is", " the sort")])
        self.every_bytes = every_bytes
        self.fail = fail
        self.fed = 0
        self.began = 0
        self.aborted = 0
        self.finished = 0
        self.vocabulary: list[str] = []
        self._pending: list[tuple[str, str]] = []
        self._shown = 0

    def begin(self, vocabulary: list[str]) -> None:
        self.began += 1
        self.vocabulary = list(vocabulary)
        self.fed = 0
        self._shown = 0
        self._pending = list(self.partials)

    def feed(self, pcm16: bytes) -> None:
        self.fed += len(pcm16)

    def partial(self) -> tuple[str, str] | None:
        due = self.fed // self.every_bytes
        if self.streaming and self._pending and due > self._shown:
            self._shown += 1
            return self._pending.pop(0)
        return None

    def finish(self) -> str:
        self.finished += 1
        if self.fail:
            raise self.fail
        return self.final

    def abort(self) -> None:
        self.aborted += 1


# ---------------------------------------------------------------------------
def _importable(module: str) -> bool:
    import importlib.util

    try:
        return importlib.util.find_spec(module) is not None
    except (ImportError, ValueError):
        return False


def create_engine(cfg: dict[str, Any]) -> SpeechEngine:
    """Pick the engine named in settings (voice.recognition). "auto" never picks a cloud engine."""
    wanted = str(cfg.get("engine") or "auto").lower()
    model = str(cfg.get("model") or "")
    language = str(cfg.get("language") or "en")
    if wanted == "openai":
        return OpenAIBatchEngine(model or "gpt-transcribe", language)
    if wanted in ("sherpa", "auto") and _importable("sherpa_onnx"):
        final = str(cfg.get("finalModel") if cfg.get("finalModel") is not None else FINAL_DEFAULT)
        return SherpaEngine(model or STREAMING_DEFAULT, "" if final in ("", "none") else final)
    if wanted in ("moonshine", "auto") and _importable("moonshine_voice"):
        return MoonshineEngine(model or "small-streaming", language)
    if wanted in ("faster-whisper", "auto") and _importable("faster_whisper"):
        return FasterWhisperEngine(model or "base.en", language)
    if wanted not in ("auto", "sherpa", "moonshine", "faster-whisper"):
        raise AgentError("stt_unavailable", f'Unknown voice engine "{wanted}" in settings.jsonc.')
    raise AgentError("stt_unavailable", "No speech engine is installed. Run setup.bat.")
