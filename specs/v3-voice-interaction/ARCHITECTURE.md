# ARCHITECTURE: Voice interaction

This document says where every piece of the voice feature lives, how the pieces talk, and what existing code is reused. Requirements are in SPEC.md, states in STATE_MACHINE.md, and the reasons for each choice in RESEARCH.md. Labels ([F], [R], [D], [A], [O]) are explained in README.md.

---

## 1. Overview

The feature adds **one new process** (the key helper) and **one new main-process controller** (`VoiceController`). It extends three existing parts: the Python agent (audio and recognition), the overlay renderer (panel and hint), and the Conductor (voice source and Edit). After the transcript is final, nothing downstream changes [D-7].

```mermaid
flowchart LR
  subgraph KH["Key helper process (new)<br/>agent/keyhook.py"]
    HOOK["WH_KEYBOARD_LL hook thread<br/>tap/hold filter + SendInput"]
    FOCUS["Focus watcher thread<br/>typing / blocked / own-window context"]
    FOCUS -- "flags (read only)" --> HOOK
  end

  subgraph MAIN["Electron main process"]
    KHB["KeyHookBridge (new)<br/>main/keyhook.ts"]
    VC["VoiceController (new)<br/>main/voice.ts<br/>+ shared/voice.ts reducer"]
    COND["Conductor (existing, small changes)"]
    AB["AgentBridge (existing, typed events added)"]
    OM["OverlayManager (existing, sendVoice added)"]
    AS["AppStateStore (new)<br/>main/appState.ts<br/>userData/state.json"]
  end

  subgraph REND["Overlay renderer (one per display)"]
    APP["App.tsx (existing)"]
    VL["VoiceLayer + VoicePanel (new)<br/>RoughFrame, Waveform, LiveTranscript"]
    PET["PetController / SpriteAnimator (existing)<br/>+ hint state, idle pause"]
    BUB["Bubble (existing)<br/>+ Edit, actions, chat tip"]
  end

  subgraph PY["Python agent process (existing)"]
    SRV["Server + App handlers"]
    VS["voice/ package (new)<br/>capture, engines, session"]
    ASK["ask pipeline (unchanged)"]
  end

  HOOK -- "NDJSON stdout:<br/>ptt_down / ptt_up / ptt_cancel" --> KHB
  KHB -- "NDJSON stdin:<br/>config / pause / resume / inject_l" --> HOOK
  KHB --> VC
  VC -- "voice.listen, voice.stop, cancel" --> AB
  AB -- "voice events: started, level, partial<br/>terminal: transcript" --> VC
  AB <--> SRV
  SRV --> VS
  SRV --> ASK
  VC -- "ask(text, {source:'voice'})" --> COND
  COND --> AB
  VC -- "lg:voice commands" --> OM
  COND -- "lg:command PetCommands" --> OM
  OM --> APP
  APP --> VL
  APP --> PET
  APP --> BUB
  APP -- "lg:voiceAction, lg:hintShown" --> VC
  VC <--> AS
```

### Ownership rules

| Concern | Owner | Never owned by |
|---|---|---|
| Deciding tap vs hold, swallowing and re-injecting keys | Key helper (synchronously, inside the hook) | Electron, because the decision must happen before the key reaches the app [R-B3] |
| Session state, timers, which display, when to submit | `VoiceController` in main [D-6] | Renderer, agent |
| Microphone, audio buffers, levels, recognition | Python agent `voice/` package [D-1, D-2] | Renderer, main |
| Panel animation phases, waveform drawing, text styling | Renderer `VoiceLayer` | Main |
| The question pipeline after submission | `Conductor` (unchanged ownership) [F-8] | `VoiceController` (it only calls `ask`) |
| Onboarding counters and the discovered flag | `AppStateStore` in main [D-10] | Renderer (it only reports "hint shown") |

---

## 2. Reuse map

| Existing component | File | How the voice feature uses it | Change |
|---|---|---|---|
| Overlay windows | `desktop/src/main/overlays.ts` | Panel is drawn in the existing transparent, click-through, `showInactive` window [F-4, D-4] | Add `sendVoice(displayId, cmd)` on channel `lg:voice`; add `displayOfPet()` getter |
| Click-through logic | `desktop/src/renderer/src/App.tsx` | Panel has no `[data-interactive]` nodes, so the overlay stays click-through [F-5, D-5] | None |
| AgentBridge | `desktop/src/main/agentBridge.ts` | Carries `voice.listen`, streams `voice` events, guarantees one terminal event, inactivity timer kept alive by level events [F-9] | Add `VoiceEvent` to the event types; skip `level` events in protocol logging; export Python candidate resolution for reuse by `KeyHookBridge` [F-30] |
| Conductor | `desktop/src/main/conductor.ts` | Receives the final transcript through `ask()` [D-7] | `ask(text, focus?, opts?)` with `source`; history `via`; tracks pending permission questions; status commands carry `voice: true` for the Edit button |
| Coordinates | `desktop/src/main/coords.ts` | Converts the foreground window rectangle (physical px) from the helper to a display [D-15] | None (reuse `targetToDip`, `displayForDip`) |
| Hotkeys | `desktop/src/main/index.ts` | Ctrl+Shift+X stop also cancels voice [FR-C2] | `stop` handler calls `voice.cancel('stop')` too; optional `voiceToggle` hotkey (P3) |
| Settings | `desktop/src/shared/settings.ts`, `customize/settings.jsonc` | New `voice` section and personality lines [SPEC §6, §8] | Add types, defaults, comments |
| Pet manifest and animator | `desktop/src/shared/pet.ts`, `SpriteAnimator.ts`, `pet.json` | Hint is a frame animation `hint` with `then: idle` [D-11] | Add `hint` to `PET_STATES` and `DEFAULT_FALLBACKS` (`hint: 'wave'`) |
| PetController | `desktop/src/renderer/src/pet/PetController.ts` | Pet position is the morph origin; idle timers must pause during voice | Add `setVoiceActive(on)` (pauses wander/sleep, hides sprite during the morph), expose `rect()` |
| roughjs helpers | `desktop/src/renderer/src/draw/ink.ts` | Panel outline uses `shapes.rect`-style generation with a fixed seed [F-16] | Add a rounded-rect path helper |
| Bubble | `desktop/src/renderer/src/components/Bubble.tsx` | Status bubble after a voice ask; error bubbles; chat box | `status` gets **Edit** when `voice`; `say` gets optional `actions`; `chat` gets `initialDraft` and the tip footer |
| History | `desktop/src/shared/history.ts`, `main/history.ts` | Voice questions are saved like typed ones [FR-P5] | Optional `via?: 'voice'` on `HistoryEntry` |
| Menu | `desktop/src/main/menu.ts` | Testing > Reset voice onboarding [FR-O5] | One menu item |
| Python server | `agent/lgagent/server.py` | Request lifecycle, cancellation, terminal guarantee [F-10] | `RequestContext.event()` for non-status streaming events; worker pool 4 to 5 [D-23] |
| Python app handlers | `agent/lgagent/app.py` | Registers `voice.listen` and the `voice.stop` notification | New handler methods, settings plumbing, `ready.voice` field |
| Foreground tracking | `agent/lgagent/platform/windows.py` | Not used for voice; the helper computes its own context [R-B6] | None |

---

## 3. New modules

### 3.1 Key helper: `agent/keyhook.py` (Python, Windows only)

A standalone script run with the agent's venv interpreter. It has no imports from `lgagent` and no third-party dependencies (ctypes only) [D-3].

**Threads**

| Thread | Job | Rules |
|---|---|---|
| Hook thread | `SetWindowsHookExW(WH_KEYBOARD_LL)`, `GetMessageW` loop, `SetTimer` for the hold threshold, the filter state machine (STATE_MACHINE.md §3), synchronous `SendInput` for re-injection | Callback must return in under 5 ms typically and under 50 ms always. No I/O, no logging of keys, no UI Automation [R-B3] |
| Focus watcher | `SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_OBJECT_FOCUS, WINEVENT_OUTOFCONTEXT)` with its own message loop; on each event computes `typing`, `blocked`, `ownWindow`, `fgRect`, `fgProcess` and stores them as plain attributes | May use `GetGUIThreadInfo` and (optionally) UI Automation; never blocks the hook thread [R-B6] |
| Writer | Drains a `queue.Queue` and writes NDJSON lines to stdout | The only thread that touches stdout |
| Reader | Reads NDJSON from stdin (config, pause, resume, inject_l, quit) and exits the process when stdin closes | Owner-death safety [D-24] |

**Context flags** (computed by the focus watcher):

| Flag | Meaning | How |
|---|---|---|
| `ownWindow` | Foreground belongs to Little Guy | Foreground PID equals the Electron main PID sent in `config` [A-11] |
| `typing` | A text field is focused | `GetGUIThreadInfo(0)` has `hwndCaret`, or the UIA focused element is Edit/Document with a writable ValuePattern [R-B6] |
| `blocked` | Never intercept L | Full-screen (`SHQueryUserNotificationState` busy or D3D full-screen, or the window covers its monitor), process on `passThroughApps`, `mstsc.exe`/VM consoles, CJK keyboard layout, Sticky Keys or Filter Keys on, `voice.enabled` false, or `paused` [FR-A7] |
| `fgRect`, `fgProcess` | Foreground window rectangle (physical px) and process name | `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` as in `platform/windows.py` |

### 3.2 `KeyHookBridge`: `desktop/src/main/keyhook.ts`

Mirrors `AgentBridge`'s process handling [F-9, F-30]. It spawns `python -u keyhook.py` with `cwd = paths.agent`, parses NDJSON lines, and emits typed events. It restarts the helper on crash (up to 3 in 60 s) and sends `config` on start and whenever settings change. On non-Windows platforms it does nothing and reports `unavailable`.

```ts
export type KeyHookEvent =
  | { type: 'hello'; version: string; hook: 'installed' | 'failed'; detail?: string }
  | { type: 'ptt_down'; t: number; ctx: { typing: boolean; fgRect: Bounds | null; fgProcess: string } }
  | { type: 'ptt_up'; t: number }
  | { type: 'ptt_cancel'; t: number; reason: 'escape' | 'lock' | 'desktop_switch' | 'reinstall' | 'max_hold' }

export class KeyHookBridge extends EventEmitter {
  state: 'stopped' | 'starting' | 'ready' | 'unavailable'
  start(): void
  configure(cfg: KeyHookConfig): void   // from settings.voice + Electron PID
  pause(reason: string): void           // e.g. a permission question is pending
  resume(reason: string): void
  injectL(): void                       // misfire in a text field (D-21)
  stop(): void
}
```

### 3.3 `VoiceController`: `desktop/src/main/voice.ts` and `desktop/src/shared/voice.ts`

The reducer lives in `shared/voice.ts` so it can be unit tested without Electron (the same pattern as `shared/history.ts`) [F-26]. `main/voice.ts` is the thin shell that turns effects into calls and owns real timers.

```ts
// shared/voice.ts (pure)
export type VoicePhase = 'off' | 'idle' | 'opening' | 'listening' | 'finalizing'
export interface VoiceState {
  phase: VoicePhase
  sid: number               // session id, increments per session; stale events are dropped
  activatedAt: number
  typingCtx: boolean
  displayId: number | null
  stable: string            // latest partial: settled prefix
  tail: string              // latest partial: tentative tail
  panelOpen: boolean
  warned: boolean
}
export type VoiceInput =
  | { type: 'KEY_DOWN'; now: number; typing: boolean; displayId: number }
  | { type: 'KEY_UP'; now: number }
  | { type: 'KEY_CANCEL'; reason: string }
  | { type: 'STOP' }                                   // Ctrl+Shift+X, lock, display removed, renderer gone
  | { type: 'AGENT_STARTED' }
  | { type: 'AGENT_PARTIAL'; stable: string; tail: string }
  | { type: 'AGENT_RESULT'; transcript: string; reason: 'ok' | 'no_speech' | 'max_length' }
  | { type: 'AGENT_ERROR'; reason: string; message: string }
  | { type: 'TIMER'; name: 'micReady' | 'warn' | 'max' | 'panelWait' | 'final' | 'cancelShow' }
  | { type: 'AVAILABILITY'; available: boolean; why?: string }
export type VoiceEffect =
  | { type: 'openPanel'; displayId: number }
  | { type: 'heading'; key: 'listening' | 'wrappingUp' | 'gotIt' | 'cancelled' }
  | { type: 'micLive' }
  | { type: 'text'; stable: string; tail: string; final: boolean }
  | { type: 'closePanel'; outcome: 'submit' | 'cancel' | 'misfire' | 'error' }
  | { type: 'startListen' } | { type: 'stopListen' } | { type: 'cancelListen' }
  | { type: 'submit'; text: string }
  | { type: 'showError'; kind: 'didntHear' | 'micDenied' | 'micMissing' | 'sttFailed'; partial?: string }
  | { type: 'injectL' }
  | { type: 'markDiscovered' }
  | { type: 'startTimer'; name: string; ms: number } | { type: 'clearTimers' }
export function reduce(s: VoiceState, e: VoiceInput, p: VoiceParams): { state: VoiceState; effects: VoiceEffect[] }
```

Level events do **not** go through the reducer. `main/voice.ts` forwards them straight to the renderer when the session id matches, so the reducer stays small and testable.

The shell's other jobs:

- Pre-flight check at `KEY_DOWN`: agent ready, voice available (`ready.voice`), and `systemPreferences.getMediaAccessStatus('microphone') !== 'denied'` [R-A5]. If any check fails it emits `showError` instead of opening the panel.
- Picks the display (D-15): `fgRect` → `targetToDip` → `displayForDip`, else `overlays.petDisplayId`. If it differs from the pet's display, it calls `overlays.movePetTo(displayId)` (existing poof).
- On `submit`, calls `conductor.ask(text, undefined, { source: 'voice' })` and, on the first success, `appState.markVoiceDiscovered()`.

### 3.4 `AppStateStore`: `desktop/src/main/appState.ts`

```ts
interface AppStateFile {
  version: 1
  voice: { discovered: boolean; discoveredAt?: string; hintsShown: number; captionShown: boolean; lastHintAt?: string }
}
```

The file is `path.join(app.getPath('userData'), 'state.json')`, written with temp file plus rename. Main sends the `voice` part to renderers inside `OverlayConfig` as `voiceOnboarding: { discovered, hintsShown, captionShown, available }`. `available` is false when the key helper or the speech engine is unavailable [FR-O6].

### 3.5 Python `agent/lgagent/voice/` package

| File | Contents |
|---|---|
| `__init__.py` | `VoiceService`: owns the loaded engine, the active session registry (`id → VoiceSession`), `describe()` for the `ready` event, background `warm()` at start [D-20] |
| `capture.py` | `MicCapture`: `sounddevice.RawInputStream(samplerate=16000, channels=1, dtype='int16', blocksize=320)`. The PortAudio callback copies bytes into a `queue.SimpleQueue` and nothing else. Maps PortAudio errors to `mic_denied`, `mic_not_found` or `mic_busy` |
| `levels.py` | Pure functions: `rms_dbfs(pcm)`, `peak_dbfs(pcm)`, `is_voiced(db, floor)`. Unit tested |
| `engines.py` | `SpeechEngine` protocol and implementations (below). `create_engine(settings)` chooses by `recognition.engine` and what is installed |
| `session.py` | `VoiceSession.run(ctx)`: the loop that drains the capture queue, emits level events every 32 ms, feeds the engine in 100 ms batches, emits partials, waits for stop/cancel/max, handles the 200 ms tail, finalizes, applies `MIN_SPEECH`, returns the terminal payload |

```python
class SpeechEngine(Protocol):
    name: str                      # e.g. "moonshine-medium-streaming"
    streaming: bool                # True if it produces partials
    def start(self, vocabulary: list[str]) -> None: ...
    def feed(self, pcm16: bytes) -> None: ...                 # 16 kHz mono int16
    def partial(self) -> tuple[str, str] | None: ...          # (stable, tail) if changed since last call
    def finish(self, timeout: float) -> str: ...              # final transcript ("" if none)
    def abort(self) -> None: ...
```

Implementations: `MoonshineEngine` (streaming, `moonshine-voice`), `SherpaEngine` (streaming Zipformer, `sherpa-onnx`), `FasterWhisperEngine` (batch: `feed` buffers, `finish` decodes with `vad_filter=True`, `initial_prompt` built from vocabulary), `OpenAIBatchEngine` (opt-in; stdlib multipart POST of a WAV built from the in-memory buffer to `/v1/audio/transcriptions` with `gpt-transcribe`) and `FakeEngine` (tests: scripted partials and final). Only the engine selected by spike S-1 plus `FakeEngine` are P1. The rest are P2 [O-1].

Engine work runs on the session's own thread (the request worker) plus whatever threads the engine library uses internally. The PortAudio callback thread never calls the engine.

---

## 4. Protocols

### 4.1 Key helper ⇄ main (NDJSON over the helper's stdin/stdout)

Helper → main:

```json
{"type":"hello","version":"1","hook":"installed"}
{"type":"ptt_down","t":81234567,"ctx":{"typing":false,"fgRect":{"x":0,"y":0,"width":1920,"height":1040},"fgProcess":"explorer.exe"}}
{"type":"ptt_up","t":81236011}
{"type":"ptt_cancel","t":81235002,"reason":"escape"}
```

Main → helper:

```json
{"type":"config","enabled":true,"vk":76,"holdMs":300,"holdMsInTextFields":400,"burstGateMs":250,"maxHoldMs":60000,"passThroughApps":["Photoshop.exe"],"ownPid":12345,"altKey":""}
{"type":"pause","reason":"confirm"}
{"type":"resume","reason":"confirm"}
{"type":"inject_l"}
```

`t` is the hook's `KBDLLHOOKSTRUCT.time` (ms). The helper logs only lifecycle lines to stderr ("hook installed", "reinstalled"), which `KeyHookBridge` writes to `logs/little-guy.log` under `[keyhook]`. It never logs key codes [FR-P6].

### 4.2 Main ⇄ agent (extends docs/PROTOCOL.md)

New request, following the existing rules (one terminal reply, optional streaming events first) [D-17]:

| type | payload | events before the terminal reply | terminal result |
|---|---|---|---|
| `voice.listen` | `maxSeconds`, `vocabulary` (configured list plus `fgProcess` mapped to a friendly app name) | `started`, `level` (~31 Hz), `partial` | `{"action":"none","transcript":"...","reason":"ok"\|"no_speech"\|"max_length","speechMs":n,"elapsedMs":n,"engine":"..."}` |

New notification: `{"type":"voice.stop","target":"r42"}`. It starts the 200 ms tail and then finalization. Cancelling uses the existing `{"type":"cancel","target":"r42"}`, which discards the audio and replies `cancelled`.

Event shape (non-terminal, new event type `voice`):

```json
{"id":"r42","type":"voice","event":"started","sampleRate":16000,"engine":"moonshine-medium-streaming","streaming":true}
{"id":"r42","type":"voice","event":"level","rms":-31.8,"peak":-18.2}
{"id":"r42","type":"voice","event":"partial","stable":"where is the","tail":" sort but","rev":6}
```

New error reasons: `mic_denied`, `mic_not_found`, `mic_busy`, `stt_unavailable` (no engine installed or the model failed to load), `stt_failed` (engine error mid-session), `voice_busy` (a session is already running).

`ready` gains `"voice": "moonshine-medium-streaming"` or `"voice": "off (no engine installed)"`. The HUD shows it next to `ai` [F-32].

`configure` gains `settings.voice` = `voice.recognition` from settings.jsonc, and the agent stores it under `Settings["voice"]`.

**Bridge behavior:** `AgentBridge.onLine` already forwards non-terminal events for pending ids and restarts the inactivity timer [F-9]. Level events arrive every 32 ms, so `voice.listen` uses a 10 s inactivity timeout. Silence still produces level events, so the timeout only fires if Python actually stalls. `logProtocol` skips `event: "level"` lines so logs stay readable.

### 4.3 Main ⇄ renderer IPC

Main → renderer on the new channel `lg:voice` (sent only to the chosen display's overlay):

```ts
export type VoiceUiCommand =
  | { kind: 'open'; sid: number; heading: string; cloud: boolean }
  | { kind: 'micLive'; sid: number; streaming: boolean }
  | { kind: 'level'; sid: number; rms: number; peak: number }
  | { kind: 'text'; sid: number; stable: string; tail: string; final: boolean }
  | { kind: 'heading'; sid: number; text: string }
  | { kind: 'close'; sid: number; outcome: 'submit' | 'cancel' | 'misfire' | 'error' }
```

The renderer computes the panel rectangle itself from its `workArea` (SPEC §5.1) and uses `PetController`'s current box as the morph origin. Main never needs layout numbers.

Additions to existing types:

- `PetCommand` `status` gains `voice?: { transcript: string }`. When present, the bubble shows **Edit**.
- `PetCommand` `say` gains `actions?: { id: VoiceActionId; label: string; primary?: boolean }[]`, where `VoiceActionId = 'openMicSettings' | 'typeInstead' | 'sendIt' | 'edit' | 'cancel'`.
- `PetCommand` `openChat` gains `draft?: string`.
- New `PetCommand` `{ kind: 'hint'; caption?: string }` for testing the hint from the menu.
- `OverlayConfig` gains `voiceOnboarding` (§3.4).

Renderer → main (preload additions to `LittleGuyApi`):

```ts
onVoice(cb: (cmd: VoiceUiCommand) => void): void
voiceAction(id: VoiceActionId, payload?: { text?: string }): void   // IPC 'lg:voiceAction'
hintShown(withCaption: boolean): void                                // IPC 'lg:hintShown'
```

`voiceAction('openMicSettings')` is handled in main with `shell.openExternal('ms-settings:privacy-microphone')`. It is a separate handler, because `lg:open` deliberately allows only http(s) [F-24]. `edit` and `typeInstead` open chat (with `draft` for edit) and cancel the active request. `sendIt` submits the shown partial.

---

## 5. Data flow

### 5.1 Happy path

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant KH as Key helper
  participant VC as VoiceController (main)
  participant R as Overlay renderer
  participant PY as Python agent
  participant C as Conductor

  U->>KH: L key-down (bare, not typing burst)
  Note over KH: swallow, SetTimer(300 ms)
  KH-->>KH: timer fires: state ACTIVE
  KH->>VC: ptt_down {typing, fgRect, fgProcess}
  VC->>VC: pre-flight (agent ready, voice available, mic not denied)
  VC->>R: lg:voice open (sid)
  R->>R: FLIP morph pet → panel (300 ms)
  VC->>PY: request voice.listen (rN)
  PY->>PY: open RawInputStream 16 kHz
  PY-->>VC: voice started
  VC->>R: micLive (waveform on)
  loop every 32 ms while held
    PY-->>VC: voice level
    VC->>R: level
  end
  loop every ≤500 ms
    PY-->>VC: voice partial
    VC->>R: text (stable, tail)
  end
  U->>KH: L key-up
  KH->>VC: ptt_up
  VC->>R: heading "Got it..."
  VC->>PY: notify voice.stop (rN)
  Note over PY: 200 ms tail, close mic, engine.finish()
  PY-->>VC: result {transcript, reason: ok}
  VC->>R: text (final) then close(submit)
  R->>R: collapse panel → pet (220 ms), state think
  VC->>C: ask(transcript, {source: voice})
  C->>PY: request ask (existing)
  PY-->>C: status / result (existing)
  C->>R: PetCommands (existing: status, point, say, draw...)
```

### 5.2 Cancel with Esc

```mermaid
sequenceDiagram
  participant U as User
  participant KH as Key helper
  participant VC as VoiceController
  participant R as Renderer
  participant PY as Python agent
  U->>KH: Esc (while ACTIVE)
  Note over KH: Esc swallowed, state SWALLOW_UNTIL_UP
  KH->>VC: ptt_cancel {reason: escape}
  VC->>PY: cancel rN
  PY-->>VC: cancelled (audio discarded)
  VC->>R: heading "Okay, never mind." then close(cancel) after 600 ms
  U->>KH: L key-up (swallowed, nothing emitted)
```

### 5.3 Microphone denied

```mermaid
sequenceDiagram
  participant KH as Key helper
  participant VC as VoiceController
  participant R as Renderer
  KH->>VC: ptt_down
  VC->>VC: getMediaAccessStatus('microphone') = denied
  VC->>R: PetCommand say (confused, micDenied, actions: Open settings, Type instead)
  Note over R: no panel opens, mic never touched
  KH->>VC: ptt_up (ignored: phase idle)
```

If the system check passes but PortAudio still fails, the agent returns `mic_denied`/`mic_not_found`/`mic_busy`, and the panel collapses into the same bubble.

---

## 6. Process, threading and failure isolation

| Failure | Effect | Containment |
|---|---|---|
| Key helper crashes | Voice unavailable; keyboard is normal (the OS removes the hook when its thread exits) | `KeyHookBridge` restarts it (3 per 60 s) [D-24]; the hint stops [FR-O6] |
| Hook silently removed by Windows after timeouts | L stops triggering voice; typing unaffected | Periodic reinstall every 60 s while idle and on unlock [R-B3] |
| Agent crashes mid-session | `AgentBridge` settles the request with `agent_exited` | Reducer treats it as `AGENT_ERROR` → `sttFailed` bubble |
| Engine slow or stuck | No final transcript | `FINAL_TIMEOUT` → last partial or `sttFailed` |
| Renderer crash | Panel disappears | `render-process-gone` → `STOP` → cancel the agent request (mic closed) [FR-C5] |
| Electron quits | Helper's stdin closes → helper exits; agent stops → stream closed | Existing `will-quit` handling plus `KeyHookBridge.stop()` |

The agent's worker pool grows to 5 [D-23]. A voice session holds one worker for up to `MAX_UTTERANCE` + `FINAL_TIMEOUT`. A click watcher during a lesson holds another, the ask that follows holds a third, and the rest stay free for `tutorial.verify`, `permissions.list` and similar.

---

## 7. Privacy and security notes

- **Keyboard:** a global hook with `SendInput` looks like a keylogger to antivirus heuristics [R-B4]. Keep `keyhook.py` short, readable and commented. It emits only push-to-talk events and logs only lifecycle lines [FR-P6].
- **Audio:** PCM exists only in the capture queue and the engine (plus the in-memory buffer for batch engines). Nothing is written to disk. `VoiceSession` drops its buffers in a `finally` block [FR-P2].
- **Visibility:** main closes the panel only after the agent has confirmed the mic is closed (terminal event, or cancel acknowledged). The exception is the `PANEL_WAIT` collapse, which happens after `voice.stop`, so the tail ends at most 200 ms later [FR-P4].
- **Permissions:** no Electron media permission handler is needed, because the renderer never calls `getUserMedia` [D-2]. Adding a deny-all `setPermissionRequestHandler` is recommended hardening anyway, because Electron approves permission requests by default [R-A5] (task T-12).
- **Screen capture:** `excludeFromCapture` hides the panel from screenshots, the same as Little Guy [F-32]. Remember this when recording demo videos.

---

## 8. Configuration flow

1. `ConfigStore` loads `customize/settings.jsonc`, including `voice` [F-22].
2. `applyConfig()` sends `voice.recognition` to the agent inside `configure`, and calls `keyHook.configure()` with the key settings plus `process.pid`.
3. On hot reload both are re-sent. Changing `voice.recognition.engine` makes the agent reload the engine in the background, and `ready.voice` is updated through a new `{"type":"voice_status","voice":"..."}` notification line that `AgentBridge` forwards as a `voiceStatus` event.
4. `AppStateStore` is loaded once at startup and its `voice` part is added to every `OverlayConfig`.
