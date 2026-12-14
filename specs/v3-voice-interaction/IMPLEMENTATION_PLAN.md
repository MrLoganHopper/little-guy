# IMPLEMENTATION PLAN: Voice interaction

Ordered tasks for a coding agent. Each task lists the files it touches, what it depends on, and acceptance criteria that can be checked. Follow SPEC.md for behavior, ARCHITECTURE.md for structure and STATE_MACHINE.md for transitions. Do not re-open decisions marked [D-n]. If something forces a change, record it in a "Deviations" section at the end of this file with the reason.

---

## 0. Ground rules

- **Branch:** work on a new branch (for example `feature/v3-voice`), never on the default branch.
- **Platform:** the key helper and microphone code are Windows-only. Every new Python module must import cleanly on non-Windows CI and degrade to "voice unavailable" there. Tests must pass without a microphone or a keyboard hook (use fakes).
- **Keep existing tests green:** `cd desktop && npm test && npm run typecheck`, and `cd agent && pytest`. Existing behavior of typed chat, lessons, drawings, permissions and history must not change [FR-T1].
- **Do not change:** the coordinate conversion logic in `desktop/src/main/coords.ts`, the Python `ask` handler logic in `agent/lgagent/app.py` (only add new handlers), `assistant.py`, `tutorials.py`, `drawing.py`, `locator.py`, `matching.py`.
- **Style:** match the codebase's existing style: short modules, a header comment explaining the file's job, comments on non-obvious choices, settings documented inline in `settings.jsonc`.
- **Privacy rules are acceptance criteria**, not suggestions: no audio to disk, no key codes in logs [FR-P2, FR-P6].
- **Honesty rule:** spike results and test results must be recorded as measured. Do not fill in numbers that were not measured, and do not describe the feature as user-validated.

---

## 1. Task graph

```mermaid
flowchart TD
  S1["S-1 Speech engine spike"]
  S2["S-2 Key hook spike"]
  T1["T-1 Settings, copy, pet state"]
  T2["T-2 Voice reducer (shared/voice.ts)"]
  T3["T-3 Key helper (agent/keyhook.py)"]
  T4["T-4 KeyHookBridge (main)"]
  T5["T-5 Agent protocol + server"]
  T6["T-6 Agent voice package"]
  T7["T-7 TS protocol types + bridge"]
  T8["T-8 AppStateStore + menu reset"]
  T9["T-9 VoiceController wiring"]
  T10["T-10 Conductor changes"]
  T11["T-11 IPC types + preload"]
  T12["T-12 Renderer voice panel"]
  T13["T-13 Bubble changes"]
  T14["T-14 Hint scheduler"]
  T15["T-15 Hint art placeholders"]
  T16["T-16 Docs"]
  T17["T-17 Verification pass"]

  S1 --> T6
  S2 --> T3
  T1 --> T2
  T1 --> T12
  T1 --> T14
  T3 --> T4
  T5 --> T6
  T5 --> T7
  T2 --> T9
  T4 --> T9
  T6 --> T9
  T7 --> T9
  T8 --> T9
  T10 --> T9
  T11 --> T9
  T11 --> T12
  T11 --> T13
  T8 --> T14
  T15 --> T14
  T9 --> T17
  T12 --> T17
  T13 --> T17
  T14 --> T17
  T16 --> T17
```

Suggested order for a single agent: S-1 and S-2 (in parallel if possible), T-1, T-2, T-5, T-6, T-7, T-3, T-4, T-8, T-10, T-11, T-9, T-12, T-13, T-15, T-14, T-16, T-17.

---

## 2. Spikes (do these first; they can change parameters but not architecture)

### S-1. Speech engine spike [O-1]

**Goal:** pick the default local engine with measurements on the target laptop.

**Files (new):** `tools/voice_bench.py`, `tools/voice_phrases.txt`, `specs/v3-voice-interaction/SPIKE_RESULTS.md`.

**Steps:**

1. In a scratch venv (or `agent/.venv`), try to install `moonshine-voice`, `sherpa-onnx` (plus one English streaming Zipformer model) and `faster-whisper` (`base.en` and `small.en`, int8). Record install success, wheel size and model download size for each [A-8].
2. Record 25 phrases from `voice_phrases.txt` with the laptop's built-in microphone, at normal speaking volume, as 16 kHz mono WAV. Use these phrases (add your own app names if needed):
   "where is the sort button", "how do I make a new folder", "show me where the share button is in Figma", "how do I add a frame in Figma", "where is the render button in Blender", "open the view menu", "what does this button do", "how do I change the font size in Word", "where is the Brightspace calendar", "teach me how to use layers", "point at the search box", "how do I undo that", "where are my downloads in File Explorer", "how do I export this as a PDF", "what's on my calendar today", plus 10 of your own.
   These recordings are spike-only test data. Store them outside the repo, or in a git-ignored folder, and delete them after the spike [FR-P2].
3. Feed each WAV through each engine in real time (100 ms chunks with sleeps, to simulate streaming). Measure:
   - time from first audio to first non-empty partial (streaming engines),
   - time from end of audio to final transcript,
   - CPU percentage during decoding,
   - transcript accuracy: exact match after lowercasing and stripping punctuation, and whether all **key terms** (app names and control names) are correct.
4. Write `SPIKE_RESULTS.md` with a results table and the choice.

**Decision rule:** choose the first engine, in the order Moonshine, sherpa-onnx, faster-whisper, that:

- installs on the target Python (3.12.2 [F-2]),
- has a p90 finalize time of 1000 ms or less for clips up to 5 s,
- has a first partial within 700 ms (streaming engines),
- gets key terms right in at least 22 of 25 phrases.

If none passes, choose the one with the best key-term accuracy and record the failures. If the default ends up without partials, FR-L4's "I'm all ears..." path becomes the main path; the UI already supports it.

**Acceptance:** `SPIKE_RESULTS.md` exists, contains only measured numbers, names the chosen default, and lists model download URLs and sizes for `setup.bat`.

### S-2. Key hook spike [A-6, A-11]

**Goal:** prove the riskiest assumptions of the key filter before building on them.

**Files (new):** `agent/keyhook.py` (minimal version, grows in T-3).

**Prove, and record in `SPIKE_RESULTS.md`:**

1. Typing "hello all lola lol" in Notepad at normal and fast speed with the hook running produces exactly that text, 10 times in a row (K-1).
2. Rollover cases "lo", "l + Shift", "l + Space", "l + Backspace" keep order and leave no stuck keys (K-2).
3. Holding L for 1 s produces a `ptt_down` / `ptt_up` pair and no characters (K-4).
4. With the Electron app running, the foreground PID while Little Guy's chat box is focused equals Electron's main `process.pid` [A-11].
5. While the agent runs 4 parallel asks with screenshots, the hook callback's measured duration stays under 50 ms (log the max duration only, never the keys) (K-15).

**Acceptance:** all 5 checks pass, or the failure and its workaround are recorded. If check 1 or 2 fails, switch the filter to a `pynput`-based implementation or plan a compiled helper, and record the deviation [R-B4].

---

## 3. Tasks

### T-1. Settings, copy and pet state

**Files:** `desktop/src/shared/settings.ts`, `customize/settings.jsonc`, `desktop/src/shared/pet.ts`, `desktop/tests/logic.test.ts`.

- Add the `voice` section (SPEC §8) to `Settings` and `DEFAULT_SETTINGS`, with inline comments in `settings.jsonc` in the file's existing style.
- Add the personality keys from SPEC §6 to the type, defaults and `settings.jsonc`.
- Add `hotkeys.voiceToggle` (default `''`).
- Add `'hint'` to `PET_STATES` and `hint: 'wave'` to `DEFAULT_FALLBACKS`.

**Acceptance:**
- `npm run typecheck` passes.
- New test: `deepMerge(DEFAULT_SETTINGS, { voice: { holdMs: 500 } })` keeps the other voice defaults.
- New test: `resolveAnimation(pet without hint, 'hint')` returns `'wave'` (or its fallback).
- With an unchanged `settings.jsonc` apart from the new section, Little Guy behaves as before (manual).

### T-2. Voice session reducer

**Files (new):** `desktop/src/shared/voice.ts`, `desktop/tests/voice.test.ts`.

- Implement `reduce(state, input, params)` exactly as STATE_MACHINE.md §1 (types in ARCHITECTURE.md §3.3). Pure: no Electron imports, no timers, no `Date.now()` (time comes in on inputs).
- `VoiceParams` carries `MIN_UTTERANCE`, `MIC_READY_TIMEOUT`, `WARN_AT`, `MAX_UTTERANCE`, `PANEL_WAIT`, `FINAL_TIMEOUT`, built from settings.

**Acceptance:**
- One test per cell of the transition table in STATE_MACHINE.md §1.3 that is not "ignored", plus a representative sample of "ignored" cells.
- Specific tests: misfire in a text field emits `injectL`; misfire outside a text field does not; `TIMER final` with partial text submits the partial; `AGENT_RESULT no_speech` emits `showError('didntHear')` and no `submit`; stale `sid` events are ignored; `markDiscovered` is emitted only together with `submit`.
- `npm test` passes.

### T-3. Key helper

**Files:** `agent/keyhook.py` (grows from S-2), `agent/tests/test_keyhook_filter.py` (new).

- Structure the code so the decision logic is a pure class, `KeyFilter.on_key(event, ctx, now) -> Decision(swallow: bool, inject: list[KeyStroke], emit: list[dict])`, plus `on_timer(now)`. The ctypes hook callback is a thin adapter around it. This makes the filter testable on any OS.
- Implement STATE_MACHINE.md §3 fully: modifier tracking, burst gate, pending/active/swallow states, Esc cancel, injected pass-through, `inject_l`, the max-hold safety net, pause/resume, config.
- Implement the focus watcher context flags (ARCHITECTURE.md §3.1). UI Automation in the watcher is optional; `GetGUIThreadInfo` is required.
- Implement the hook reinstall schedule (§3.3), the stdout writer thread, the stdin reader thread, and exit on stdin close.
- Lifecycle logging only, to stderr. **No key codes in any log** [FR-P6].

**Acceptance:**
- `pytest agent/tests/test_keyhook_filter.py` covers: tap → re-inject; hold → `ptt_down` then `ptt_up`; rollover order; auto-repeat swallowed; modifiers pass; burst gate passes; Esc in ACTIVE cancels and is swallowed; Esc outside ACTIVE passes; injected events pass; blocked/ownWindow/paused contexts pass; text-field threshold 400 ms; `inject_l` only in IDLE.
- Manual: K-1 to K-6 and K-9 from TEST_PLAN.md pass on the target laptop.
- `grep` of the helper's log output during a typing session shows no key codes or characters.

### T-4. KeyHookBridge (main)

**Files:** `desktop/src/main/keyhook.ts` (new), `desktop/src/main/python.ts` (new, the interpreter candidate list extracted from `agentBridge.ts`), `desktop/src/main/agentBridge.ts` (use `python.ts`).

- Spawn `keyhook.py` with the same interpreter resolution as the agent [F-30], parse NDJSON, emit `KeyHookEvent`s, restart up to 3 times in 60 s, then become `unavailable` [D-24].
- `configure()` sends `config` with `ownPid: process.pid`. `pause()`/`resume()` are reference-counted by reason. `stop()` closes stdin.
- On non-Windows platforms, become `unavailable` immediately.

**Acceptance:**
- Killing the helper from Task Manager restarts it, and after 4 kills within a minute the HUD shows `voice: off (key helper)`.
- Quitting Little Guy leaves no `python.exe keyhook.py` process running.
- Agent startup behavior is unchanged after the `python.ts` extraction (existing tests pass, manual start).

### T-5. Agent protocol and server

**Files:** `agent/lgagent/server.py`, `agent/lgagent/app.py`, `agent/lgagent/settings.py`, `docs/PROTOCOL.md`, `agent/tests/test_voice_protocol.py` (new).

- Add `RequestContext.event(kind: str, **fields)` that sends `{"id", "type": "voice", "event": kind, ...}` under the same lock and finished-check as `status()`.
- Register handler `voice.listen` and notification `voice.stop` (looks up the session by `target`, sets its stop event).
- Increase `max_workers` from 4 to 5 [D-23].
- Add `voice` defaults to `settings.DEFAULTS` (engine, model, language, vocabulary).
- Add `voice` to the `ready` event, and emit `{"type": "voice_status", "voice": "..."}` when the engine finishes loading or fails.
- Document everything in `docs/PROTOCOL.md` (request table, events, notification, error reasons).

**Acceptance (with `FakeEngine` and a fake capture source from T-6):**
- `voice.listen` → `started` → levels → partials → `voice.stop` → exactly one `result` with the scripted transcript.
- `cancel` during capture → exactly one `cancelled`; the fake capture reports it was closed.
- Silence-only fake audio → `result` with `reason: "no_speech"`.
- A second `voice.listen` while one runs → `error` `voice_busy`.
- Existing `test_server.py` tests still pass.

### T-6. Agent voice package

**Files (new):** `agent/lgagent/voice/__init__.py`, `capture.py`, `levels.py`, `engines.py`, `session.py`, `agent/requirements-voice.txt`, `agent/tests/test_voice_levels.py`, `agent/tests/test_voice_session.py`. **Modified:** `setup.bat`, `agent/requirements.txt` (only if the team prefers one file; default is a separate `requirements-voice.txt` installed by `setup.bat`).

- `capture.py`: `MicCapture` using `sounddevice.RawInputStream` at 16 kHz mono int16, 320-frame blocks; the callback only enqueues bytes. Map PortAudio errors to `mic_denied` / `mic_not_found` / `mic_busy`. Provide `FakeCapture` that plays a WAV or scripted silence for tests.
- `levels.py`: `rms_dbfs`, `peak_dbfs`, voiced-frame counting against an adaptive floor.
- `engines.py`: `SpeechEngine` protocol, the engine chosen in S-1, `FakeEngine`, and `create_engine(settings)`. Other engines are P2.
- `session.py`: the loop in STATE_MACHINE.md §4, with the parameters in SPEC.md §7. Buffers dropped in `finally`.
- `VoiceService.warm()` loads the engine in a background thread at startup [D-20].
- `setup.bat`: install `requirements-voice.txt` and pre-download the chosen model (using the URLs from S-1). If the download fails, setup continues and voice reports `off (no engine installed)`.

**Acceptance:**
- Unit tests for `levels.py` (known sine and silence buffers give expected dBFS within ±0.5 dB).
- Session tests with `FakeCapture` + `FakeEngine`: tail of 200 ms is captured after stop; max length produces `reason: "max_length"`; `MIN_SPEECH` rule; buffers are released (assert the session holds no PCM after it returns).
- On the target laptop: holding L and saying "where is the sort button" gives a final transcript within the S-1 measured budget (manual, logged in T-17).
- A search of the repo and `%TEMP%` after a session finds no new audio files.

### T-7. TypeScript protocol types and bridge

**Files:** `desktop/src/shared/protocol.ts`, `desktop/src/main/agentBridge.ts`.

- Add `'voice.listen'` to `AgentRequestType`; add `VoiceEvent` (`started`, `level`, `partial`) to `AgentEvent`; add `voice` to `ReadyEvent`.
- In `onLine`, when `logProtocol` is on, skip lines with `"event":"level"`.
- Handle the id-less `voice_status` line: update `ready.voice` and emit `voiceStatus`.

**Acceptance:** typecheck passes; with `logProtocol: true`, a 5 s voice session writes partials and the result to the log but no level lines.

### T-8. AppStateStore and menu reset

**Files (new):** `desktop/src/main/appState.ts`. **Modified:** `desktop/src/main/menu.ts`, `desktop/src/shared/ipc.ts` (`OverlayConfig.voiceOnboarding`), `desktop/src/main/overlays.ts` (include it in `overlayConfig`).

- Load and save `userData/state.json` (temp file plus rename). Unknown or corrupt files are replaced with defaults and logged.
- Methods: `markVoiceDiscovered()`, `recordHintShown(withCaption)`, `resetVoiceOnboarding()`.
- Menu: Testing > **Reset voice onboarding** and Testing > **Play voice hint now**.

**Acceptance:** reset from the menu makes the hint play again after `firstAfterMs` (manual); a corrupt `state.json` does not prevent startup.

### T-9. VoiceController wiring

**Files (new):** `desktop/src/main/voice.ts`. **Modified:** `desktop/src/main/index.ts`, `desktop/src/main/overlays.ts`.

- Implement the shell around `reduce()` (ARCHITECTURE.md §3.3, STATE_MACHINE.md §2): pre-flight, display choice (D-15), effects, real timers, sid routing of agent voice events, forwarding of level events.
- `overlays.sendVoice(displayId, cmd)` on channel `lg:voice`.
- In `index.ts`: construct `KeyHookBridge` and `VoiceController`; configure both in `applyConfig`; the `stop` hotkey also dispatches `STOP`; `screen` `display-removed` and overlay `render-process-gone` dispatch `STOP`; power/lock events (`powerMonitor` `lock-screen`, `suspend`) dispatch `STOP`; `will-quit` stops the helper.
- IPC handlers for `lg:voiceAction` (openMicSettings via `shell.openExternal('ms-settings:privacy-microphone')`, typeInstead, sendIt, edit, cancel) and `lg:hintShown`.
- Main-process hardening: `session.defaultSession.setPermissionRequestHandler` that denies all requests, because the renderer needs none [R-A5].

**Acceptance:** integration tests I-1 to I-8 in TEST_PLAN.md pass on the target laptop.

### T-10. Conductor changes

**Files:** `desktop/src/main/conductor.ts`, `desktop/src/shared/history.ts`, `desktop/src/main/history.ts` (if needed), `desktop/tests/logic.test.ts` or `v2.test.ts`.

- `ask(text, focus?, opts?: { source?: 'typed' | 'voice' })`. Remember the source for the history entry and for status commands (`voice: { transcript }` while the voice question is pending).
- `HistoryEntry.via?: 'voice'`; `entryFor` passes it through. Old entries without `via` still parse.
- Emit `confirmOpen` / `confirmClosed` events so `VoiceController` can `pause`/`resume` the helper [D-14].
- Add `openChat(draft?)` support through the `openChat` PetCommand.

**Acceptance:** existing history tests pass; a new test shows a voice entry round-trips with `via: "voice"`; typed questions have no `via` field.

### T-11. IPC types and preload

**Files:** `desktop/src/shared/ipc.ts`, `desktop/src/preload/index.ts`.

- Add `VoiceUiCommand`, `VoiceActionId`, the `PetCommand` additions (status `voice`, say `actions`, openChat `draft`, `hint`), `OverlayConfig.voiceOnboarding`, and the preload methods `onVoice`, `voiceAction`, `hintShown` (ARCHITECTURE.md §4.3).
- Keep the preload narrow: no new generic channels.

**Acceptance:** typecheck passes; the main handlers validate argument types the same way existing handlers do (`guard(e)` plus type checks).

### T-12. Renderer voice panel

**Files (new):** `desktop/src/renderer/src/voice/VoiceLayer.tsx`, `VoicePanel.tsx`, `RoughFrame.tsx`, `Waveform.tsx`, `LiveTranscript.tsx`, `morph.ts`, `desktop/src/shared/level.ts`, `desktop/tests/level.test.ts`. **Modified:** `desktop/src/renderer/src/App.tsx` (mount `VoiceLayer`), `desktop/src/renderer/src/pet/PetController.ts` (`setVoiceActive`, `rect()`), `desktop/src/renderer/src/draw/ink.ts` (rounded-rect path helper), `desktop/src/renderer/src/styles.css`.

- Implement SPEC.md §5.1 to §5.4 and STATE_MACHINE.md §5.
- `shared/level.ts`: the pure envelope (dBFS to normalized 0..1 with adaptive floor, attack/release smoothing) with unit tests.
- Waveform on a canvas at `devicePixelRatio`, rAF only while open, jitter computed once per mount.
- Panel DOM must contain **no** `data-interactive` attribute and no focusable elements [D-5].
- Morph via `Element.animate()` on `transform`/`opacity` only; reverse when closed during expansion; reduced-motion crossfade.
- Hidden live region: polite, atomic, announces "Listening" and the final transcript only.

**Acceptance:**
- `level.test.ts`: silence stays near 0, a −12 dBFS tone reaches about 1, release decays over about 200 ms.
- Manual M-1 to M-5 and M-8 pass.
- DevTools Performance recording of one 10 s session shows no long tasks over 50 ms in the renderer and no layout during the morph (manual, noted in T-17).

### T-13. Bubble changes

**Files:** `desktop/src/renderer/src/components/Bubble.tsx`, `desktop/src/renderer/src/App.tsx`, `desktop/src/renderer/src/styles.css`.

- Status mode: when `voice` is present, show **Edit** (ghost) before **Cancel**.
- Say mode: render `actions` buttons; clicking calls `api.voiceAction(id, payload)`.
- Chat mode: accept `initialDraft` (cursor at end); show the tip footer when `voiceOnboarding.discovered` is false and `voice.showTip` is true and voice is available.

**Acceptance:** M-10 (Edit flow) and the error bubbles in I-5 and I-6 behave as specified; typed chat is otherwise unchanged (R-1).

### T-14. Hint scheduler

**Files (new):** `desktop/src/renderer/src/pet/hintScheduler.ts`, `desktop/tests/hint.test.ts`. **Modified:** `desktop/src/renderer/src/App.tsx`, `desktop/src/renderer/src/pet/PetController.ts` (an "is idle and eligible" query).

- Pure function `nextHintDelay(counters, params)` and eligibility check `canShowHint(petState)` with tests; App wiring with a timer that only counts awake idle time.
- On play: `c.setState('hint', true)`, show the caption bubble the first time ever, call `api.hintShown(withCaption)`.
- Stop scheduling when `voiceOnboarding.discovered` or `!voiceOnboarding.available`, or when the per-session cap is reached.

**Acceptance:** `hint.test.ts` covers the backoff sequence and cap; manual U-1 dry run with a reset state shows the first hint after about 60 s.

### T-15. Hint art placeholders

**Files (new):** `customize/pets/little-guy/hint-1.svg` to `hint-6.svg`. **Modified:** `customize/pets/little-guy/pet.json`.

- Simple placeholder SVGs in the pet's existing colors and stroke style (SPEC §5.5) so the feature is testable. Mark them as placeholders in a comment inside each SVG. Final art is a designer task [O-6].
- Add the `hint` animation with per-frame durations and `"loop": false, "then": "idle"`.

**Acceptance:** Right-click > Customize > Preview pet animations shows the `hint` state; no missing-file warnings in the log.

### T-16. Documentation

**Files:** `README.md`, `docs/PROTOCOL.md` (from T-5), `docs/CUSTOMIZING.md`, `ROADMAP.md`.

- README: a "Talk to him" section (hold L, Esc to cancel, Edit), the known limitations (Administrator windows, full-screen apps, text-field threshold), the privacy statement (local recognition, mic only while held, no audio saved), and setup notes for the speech model.
- CUSTOMIZING: the `voice` settings, the `hint` pet state, and the new personality lines.
- ROADMAP: move "Voice in" from Later to done once T-17 passes; add the open decisions O-2, O-3, O-5, O-8, O-9, O-11 as follow-ups.

**Acceptance:** every setting in SPEC §8 is documented; the README limitation list matches FR-A7 and FR-A11.

### T-17. Verification pass

Run everything in TEST_PLAN.md §2 to §4 that can run on the target laptop, record pass/fail with dates in `specs/v3-voice-interaction/TEST_RESULTS.md`, and list anything not run and why. Do not mark the feature done with failing P1 items.

---

## 4. Affected files summary

| Area | New | Modified |
|---|---|---|
| Key helper | `agent/keyhook.py`, `agent/tests/test_keyhook_filter.py` | none |
| Agent | `agent/lgagent/voice/` (5 files), `agent/requirements-voice.txt`, `agent/tests/test_voice_*.py` | `server.py`, `app.py`, `settings.py`, `setup.bat` |
| Main | `main/keyhook.ts`, `main/python.ts`, `main/voice.ts`, `main/appState.ts` | `index.ts`, `overlays.ts`, `conductor.ts`, `agentBridge.ts`, `menu.ts`, `history.ts` (maybe) |
| Shared | `shared/voice.ts`, `shared/level.ts` | `settings.ts`, `pet.ts`, `protocol.ts`, `ipc.ts`, `history.ts` |
| Preload | none | `preload/index.ts` |
| Renderer | `voice/` (6 files), `pet/hintScheduler.ts` | `App.tsx`, `Bubble.tsx`, `PetController.ts`, `ink.ts`, `styles.css` |
| Content | `customize/pets/little-guy/hint-*.svg` | `customize/settings.jsonc`, `customize/pets/little-guy/pet.json` |
| Tests | `desktop/tests/voice.test.ts`, `level.test.ts`, `hint.test.ts` | `logic.test.ts` |
| Docs | `specs/v3-voice-interaction/SPIKE_RESULTS.md`, `TEST_RESULTS.md` | `README.md`, `docs/PROTOCOL.md`, `docs/CUSTOMIZING.md`, `ROADMAP.md`, `.gitignore` (spike recordings folder, if any) |

## 5. New dependencies

| Dependency | Where | Why | Notes |
|---|---|---|---|
| `sounddevice` (bundles PortAudio, needs CFFI) | Python agent | Microphone capture [D-2] | **Verified** Windows install path [R-A5] |
| The engine chosen in S-1 (`moonshine-voice`, `sherpa-onnx` or `faster-whisper`) | Python agent | Recognition [D-1] | Plus a model download at setup |
| none | Desktop | roughjs, React and Electron already cover the panel | No new npm packages |
| none | Key helper | ctypes only | |

## 6. Definition of done

- All P1 requirements in SPEC.md are implemented, or each missing one is listed as a deviation with a reason.
- Unit tests for the reducer, key filter, levels, envelope, hint scheduler and voice protocol pass, along with every pre-existing test.
- Manual and integration checks in TEST_PLAN.md §3 and §4 are recorded in `TEST_RESULTS.md`, with no failing P1 item.
- README documents the limitations and privacy behavior.
- No audio files and no key logs are produced by normal use.

## 7. Deviations

Recorded during the V3 build (2026-12-09/10). None changes a [D-n] decision.

| # | Plan said | Built | Why |
|---|---|---|---|
| 1 | Run spikes S-1 and S-2 first | **Not run.** They need the Windows laptop, its microphone and real typing. The code was built so they can run now: `tools/voice_bench.py` (S-1) and the helper itself (S-2). Results go in `SPIKE_RESULTS.md`. | The build was done in a Linux workspace without a microphone, keyboard hook or Electron display. |
| 2 | Engine chosen by S-1 | `"auto"` picks **sherpa-onnx** if installed (the default setup.bat installs), else Moonshine Voice, else faster-whisper. sherpa-onnx runs two models: a streaming Zipformer for the live words while you hold, and Moonshine base (int8) that re-reads the whole sentence when you let go for the final text. A small vocabulary fixer snaps near-misses onto the names in `voice.recognition.vocabulary`. See #13. | The user's laptop is Windows on ARM: `moonshine-voice` and `faster-whisper` (via `av` and `ctranslate2`) have no win_arm64 wheels; sherpa-onnx, onnxruntime and sounddevice do. |
| 3 | OpenAI engine (opt-in) | Batch upload on release (`gpt-transcribe`), no realtime streaming. | P2, opt-in only, stdlib HTTP (no new dependency). |
| 4 | Focus watcher via `SetWinEventHook` (+ optional UI Automation) | Polls the foreground window every 250 ms (`GetGUIThreadInfo` caret, process, rect, keyboard layout, full-screen, Sticky/Filter Keys). No UI Automation. | Same polling the agent's `_ForegroundTracker` already uses; simpler, no COM threading. Text fields that don't show a system caret (some canvas apps) get the 300 ms threshold instead of 400 ms. |
| 5 | Helper reacts to lock/unlock itself | Electron's `powerMonitor` (lock, unlock, suspend, resume) sends the helper a `reset` command; lock and suspend also end the voice session. | No hidden window needed in the helper. |
| 6 | `altKey`: Right Ctrl or Caps Lock | Right Ctrl only. | Caps Lock would need to be swallowed (it toggles), which contradicts "never swallowed". |
| 7 | Hint scheduler in `renderer/src/pet/hintScheduler.ts`; state parser in `main/appState.ts` | Pure logic in `shared/hint.ts` and `shared/stateFile.ts`; wiring in `App.tsx` and `main/appState.ts`. | The desktop tests import `src/shared` directly; renderer files use the `@shared` alias, which `node --test` can't resolve. |
| 8 | Double-click toggle (FR-A10, P3) | Not built. A configurable toggle hotkey (`hotkeys.voiceToggle`, empty by default) is. | Clicking the pet already opens typed chat; a hotkey gives the same fallback without changing that. |
| 9 | Python 3.12 wheel risk for Moonshine | `requirements-voice.txt` is sounddevice + numpy + sherpa-onnx, all with wheels for x64 and ARM64 Windows. If the install still fails, setup says so plainly and carries on; Little Guy works without voice. | The faster-whisper fallback tried to build `av` from source on ARM and failed (reported by the user, 2026-12-10). |
| 10 | `test_server.py::test_configure_notification_has_no_reply` unchanged | Assertion now ignores the id-less `voice_status` broadcast. | The agent announces when the speech engine loads; that is a broadcast, not a reply to `configure`. |
| 11 | Panel copy only | After a voice question is submitted, main sends the first "You asked: ..." status bubble itself (with Edit), like the typed path does in the renderer. | The Python fast path can answer before sending any status event, which would have left no bubble with Edit. |
| 13 | Engine measured on the laptop (S-1) | Pre-check in the cloud workspace on **synthetic speech** (a Piper TTS voice plus light noise, 15 phrases from `tools/voice_phrases.txt`, x86 CPU, 2 threads), run through `SherpaEngine` in 100 ms chunks: Zipformer alone WER 0.17, key terms 8/15; Zipformer + Moonshine-base re-read WER 0.00, key terms 15/15, final text ready at most 303 ms after the audio ends, first live words about 1.1 s into a phrase. **Not a substitute for S-1:** a real voice, a real microphone and the ARM CPU will give different numbers. | Needed a choice before S-1 could run, because the planned engines don't install on the user's machine. |
| 14 | No wake word [D-8] | Opt-in "listen for my name" added at the user's request (2026-12-10), with seven wake words they chose. Design, consent flow and measured results in WAKE_WORD.md. | A user who never discovers L can still talk to him. D-8 still holds for push-to-talk. |
| 12 | Hint art by a designer | Placeholder frames `hint-1..6.svg` in the pet's style (squash, poof, L keycap pressed twice, keycap + microphone with sound arcs). | Lets the feature be tested now; replace with final art (O-6). |
