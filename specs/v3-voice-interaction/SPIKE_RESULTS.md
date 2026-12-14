# SPIKE RESULTS

**Status: not run yet.** Both spikes need the Windows laptop. Fill this in
with measured numbers only (IMPLEMENTATION_PLAN.md section 0, honesty rule).

## S-1. Speech engine

1. Run `setup.bat` (installs the voice engine and downloads its model).
2. Record the phrases (keep the WAVs outside the repo and delete them after):
   `agent\.venv\Scripts\python.exe tools\voice_bench.py --record C:\Users\<you>\voice-bench`
3. Measure every installed engine:
   `agent\.venv\Scripts\python.exe tools\voice_bench.py C:\Users\<you>\voice-bench`
   It compares sherpa-onnx with the Moonshine-base re-read (the default), with Moonshine-tiny, and live words only.
   On regular x64 Windows you can also `pip install moonshine-voice` or `faster-whisper` first to compare those.
4. Paste the printed table here and apply the decision rule in IMPLEMENTATION_PLAN.md S-1.
   If the winner is not the current default, set `"voice" > "recognition" > "engine"` (and `"model"`) in `customize/settings.jsonc`.

| Engine | First words (median) | Final after audio ends (p90) | WER | Key terms right |
|---|---|---|---|---|
| (not run) | | | | |

A cloud pre-check on synthetic speech is in IMPLEMENTATION_PLAN.md section 7, #13. It does not replace this table.

Machine (CPU, RAM, Windows version, Python version):

Decision:

## S-2. Key hook

Start Little Guy (`start.bat`), open Notepad, and check:

| Check | Result |
|---|---|
| 1. "hello all lola lol" typed slowly and fast, 10 times: exact text | (not run) |
| 2. Rollover "lo", "l"+Shift, "l"+Space, "l"+Backspace: order kept, no stuck keys | (not run) |
| 3. Hold L 1 s: panel opens, no "l" typed, release submits | (not run) |
| 4. With Little Guy's chat box focused, L types normally (confirms A-11) | (not run) |
| 5. Typing while Little Guy answers 3-4 questions: no lag; HUD still shows voice on | (not run) |

If 1 or 2 fails: note what was typed, and see RESEARCH.md R-B4 for the fallbacks.
