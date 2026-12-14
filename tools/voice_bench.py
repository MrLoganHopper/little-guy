"""Spike S-1: measure the speech engines on THIS laptop and microphone.

Run with the agent's Python (agent\\.venv\\Scripts\\python.exe):

  1) Record the test phrases (one WAV each, kept OUTSIDE the repo):
        python tools\\voice_bench.py --record C:\\Users\\you\\voice-bench
     Press Enter, say the phrase shown, press Enter again.
     Add your own lines to tools\\voice_phrases.txt first if you like.

  2) Run every installed engine over them, in real time like a real hold:
        python tools\\voice_bench.py C:\\Users\\you\\voice-bench
     Paste the table it prints into specs\\v3-voice-interaction\\SPIKE_RESULTS.md.

  3) Delete the recordings when you're done (they are your voice).

Measures, per engine: time to the first live words, time from the end of
the audio to the final transcript, word error rate, and whether the key
terms (app and control names) came out right. Decision rule:
specs/v3-voice-interaction/IMPLEMENTATION_PLAN.md, S-1.
"""
from __future__ import annotations

import argparse
import re
import statistics
import sys
import time
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "agent"))

from lgagent.voice.engines import FasterWhisperEngine, MoonshineEngine, SherpaEngine, SpeechEngine  # noqa: E402

PHRASES = ROOT / "tools" / "voice_phrases.txt"
VOCAB = ["Little Guy", "Figma", "Blender", "File Explorer", "Brightspace", "Word", "PDF"]
KEY_TERMS = {"sort", "folder", "share", "figma", "frame", "render", "blender", "view", "font", "word",
             "brightspace", "calendar", "layers", "search", "undo", "downloads", "explorer", "pdf", "export"}


def phrases() -> list[str]:
    return [line.strip() for line in PHRASES.read_text(encoding="utf-8").splitlines() if line.strip()]


def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.lower())


def wer(ref: str, hyp: str) -> float:
    r, h = words(ref), words(hyp)
    d = list(range(len(h) + 1))
    for i, rw in enumerate(r, 1):
        prev, d[0] = d[0], i
        for j, hw in enumerate(h, 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (rw != hw))
            prev, d[j] = d[j], cur
    return d[len(h)] / max(1, len(r))


def key_terms_ok(ref: str, hyp: str) -> bool:
    need = {w for w in words(ref) if w in KEY_TERMS}
    return need <= set(words(hyp))


def record(folder: Path) -> None:
    import sounddevice as sd

    folder.mkdir(parents=True, exist_ok=True)
    for i, text in enumerate(phrases(), 1):
        input(f"\n[{i}] Press Enter, then say: \"{text}\"")
        chunks: list[bytes] = []
        stream = sd.RawInputStream(samplerate=16000, channels=1, dtype="int16", blocksize=320,
                                   callback=lambda data, *_: chunks.append(bytes(data)))
        with stream:
            input("    ...recording. Press Enter when you've finished.")
        with wave.open(str(folder / f"{i:02d}.wav"), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(b"".join(chunks))
    print(f"\nSaved {len(phrases())} recordings in {folder}. Delete them when you're done.")


def run_one(engine: SpeechEngine, pcm: bytes, realtime: bool) -> tuple[float | None, float, str]:
    engine.begin(VOCAB)
    step = 3200  # 100 ms
    start = time.perf_counter()
    first: float | None = None
    for i in range(0, len(pcm), step):
        engine.feed(pcm[i:i + step])
        if first is None and engine.partial():
            first = time.perf_counter() - start
        if realtime:
            time.sleep(max(0.0, (i + step) / 32000 - (time.perf_counter() - start)))
    end_audio = time.perf_counter()
    text = engine.finish()
    return first, time.perf_counter() - end_audio, text


def bench(folder: Path, realtime: bool) -> None:
    files = sorted(folder.glob("*.wav"))
    refs = phrases()
    candidates: list[SpeechEngine] = []
    for factory in (lambda: SherpaEngine(), lambda: SherpaEngine(final_model="moonshine-tiny-en"),
                    lambda: SherpaEngine(final_model=""),
                    lambda: MoonshineEngine("small-streaming"), lambda: MoonshineEngine("medium-streaming"),
                    lambda: FasterWhisperEngine("base.en"), lambda: FasterWhisperEngine("small.en")):
        try:
            e = factory()
            print(f"loading {e.name} ...", flush=True)
            t = time.perf_counter()
            e.load()
            print(f"  loaded in {time.perf_counter() - t:.1f} s")
            candidates.append(e)
        except Exception as exc:  # noqa: BLE001
            print(f"  skipped: {exc}")
    rows = []
    for e in candidates:
        firsts, finals, wers, keys = [], [], [], 0
        for f in files:
            idx = int(f.stem) - 1 if f.stem.isdigit() else -1
            ref = refs[idx] if 0 <= idx < len(refs) else ""
            with wave.open(str(f), "rb") as w:
                pcm = w.readframes(w.getnframes())
            first, final, text = run_one(e, pcm, realtime)
            if first is not None:
                firsts.append(first)
            finals.append(final)
            if ref:
                wers.append(wer(ref, text))
                keys += key_terms_ok(ref, text)
            print(f"  {e.name:32} {f.name}  {final * 1000:6.0f} ms  \"{text}\"")
        p90 = sorted(finals)[max(0, int(len(finals) * 0.9) - 1)] if finals else 0
        rows.append((e.name, statistics.median(firsts) if firsts else None, p90,
                     statistics.mean(wers) if wers else None, keys, len(wers)))
    print("\n| Engine | First words (median) | Final after audio ends (p90) | WER | Key terms right |")
    print("|---|---|---|---|---|")
    for name, first, p90, w, keys, n in rows:
        fw = f"{first * 1000:.0f} ms" if first is not None else "n/a (no live words)"
        print(f"| {name} | {fw} | {p90 * 1000:.0f} ms | {w:.2f} | {keys}/{n} |" if w is not None
              else f"| {name} | {fw} | {p90 * 1000:.0f} ms | n/a | n/a |")
    print(f"\n{len(files)} recordings, {'real time' if realtime else 'as fast as possible'}. "
          "Machine: fill in CPU and RAM. Pick per IMPLEMENTATION_PLAN.md S-1.")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", type=Path)
    ap.add_argument("--record", action="store_true", help="record the phrases into the folder")
    ap.add_argument("--fast", action="store_true", help="don't pace the audio in real time")
    a = ap.parse_args()
    if a.record:
        record(a.folder)
    else:
        bench(a.folder, realtime=not a.fast)


if __name__ == "__main__":
    main()
