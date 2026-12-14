# STATE MACHINES: Voice interaction

Five cooperating state machines make up the feature. Each one has a single owner [D-6]:

| # | Machine | Owner | File (new) |
|---|---|---|---|
| 1 | Voice session (the master) | Electron main, `VoiceController` | `desktop/src/shared/voice.ts` (pure reducer), `desktop/src/main/voice.ts` (shell) |
| 2 | Key filter (tap vs hold) | Key helper hook thread | `agent/keyhook.py` |
| 3 | Audio and recognition session | Python agent | `agent/lgagent/voice/session.py` |
| 4 | Panel presentation | Overlay renderer | `desktop/src/renderer/src/voice/VoiceLayer.tsx` |
| 5 | Onboarding hint | Renderer scheduler, persisted by main | `desktop/src/renderer/src/pet/hintScheduler.ts`, `desktop/src/main/appState.ts` |

Every message between machines carries a session id (`sid` in Electron, the request id `rN` in the agent). Events with a stale id are dropped. This is how late events from a cancelled session are kept from affecting a new one.

Timer and threshold values are defined once in SPEC.md §7 and referenced here by name.

---

## 1. Voice session (VoiceController, main)

### 1.1 Diagram

```mermaid
stateDiagram-v2
  [*] --> off
  off --> idle: AVAILABILITY(true)
  idle --> off: AVAILABILITY(false)

  idle --> idle: KEY_DOWN [pre-flight fails] / showError
  idle --> opening: KEY_DOWN [pre-flight ok] / openPanel, startListen, timer micReady

  opening --> listening: AGENT_STARTED / micLive, timers warn + max
  opening --> idle: TIMER micReady / cancelListen, close(error), showError(micMissing)
  opening --> idle: AGENT_ERROR / close(error), showError(by reason)

  listening --> listening: AGENT_PARTIAL / text
  listening --> listening: TIMER warn / heading wrappingUp
  listening --> finalizing: TIMER max / stopListen, heading gotIt, timers panelWait + final

  opening --> idle: KEY_UP [misfire] / cancelListen, close(misfire), injectL if typing
  listening --> idle: KEY_UP [misfire] / cancelListen, close(misfire), injectL if typing
  opening --> finalizing: KEY_UP / stopListen, heading gotIt, timers panelWait + final
  listening --> finalizing: KEY_UP / stopListen, heading gotIt, timers panelWait + final

  opening --> idle: KEY_CANCEL or STOP / cancelListen, heading cancelled, close(cancel)
  listening --> idle: KEY_CANCEL or STOP / cancelListen, heading cancelled, close(cancel)
  listening --> idle: AGENT_ERROR / close(error), showError

  finalizing --> finalizing: AGENT_PARTIAL / text
  finalizing --> finalizing: TIMER panelWait / close(submit), pendingStatus(latest text)
  finalizing --> idle: AGENT_RESULT ok, non-empty / text(final), close(submit), submit, markDiscovered
  finalizing --> idle: AGENT_RESULT no_speech or empty / close(error), showError(didntHear)
  finalizing --> idle: TIMER final [partial non-empty] / cancelListen, close(submit), submit(partial), markDiscovered
  finalizing --> idle: TIMER final [no text] / cancelListen, close(error), showError(sttFailed)
  finalizing --> idle: AGENT_ERROR / close(error), showError(sttFailed, partial if any)
  finalizing --> idle: KEY_CANCEL or STOP / cancelListen, close(cancel)
```

### 1.2 Guards

| Guard | Definition |
|---|---|
| pre-flight ok | `AgentBridge.state === 'ready'`, `ready.voice` does not start with `off`, `systemPreferences.getMediaAccessStatus('microphone') !== 'denied'`, and no other session is active |
| misfire | `now - activatedAt < MIN_UTTERANCE` **and** `stable + tail` is empty |
| partial non-empty | `(stable + tail).trim().length > 0` |

### 1.3 Complete transition table

"Ignored" means the event is logged at debug level and causes no state change and no effects.

| Phase ↓ / Event → | KEY_DOWN | KEY_UP | KEY_CANCEL / STOP | AGENT_STARTED | AGENT_PARTIAL | AGENT_RESULT | AGENT_ERROR | TIMER |
|---|---|---|---|---|---|---|---|---|
| **off** | ignored (the helper is disabled, so this is rare) | ignored | ignored | ignored | ignored | ignored | ignored | ignored |
| **idle** | pre-flight → `opening`, or `showError` | ignored | ignored | ignored (stale) | ignored (stale) | ignored (stale) | ignored (stale) | ignored |
| **opening** | ignored | misfire → `idle`; else → `finalizing` | → `idle` (cancel) | → `listening` | → `listening` + text (treat as started) | → `finalizing` handling (rare) | → `idle` + error | `micReady` → `idle` + `micMissing` |
| **listening** | ignored | misfire → `idle`; else → `finalizing` | → `idle` (cancel) | ignored | text | `max_length` or `ok` → handled as in finalizing | → `idle` + error | `warn` → heading; `max` → `finalizing` |
| **finalizing** | ignored [§1.5] | ignored (after `max`) | → `idle` (cancel) | ignored | text | → `idle` (submit or `didntHear`) | → `idle` + `sttFailed` | `panelWait` → collapse; `final` → submit partial or `sttFailed` |

Any phase except `off`: `AVAILABILITY(false)` → cancel the session if one is active → `off`.

### 1.4 Error mapping

| Source | Reason | Bubble (SPEC §6) | Actions |
|---|---|---|---|
| Pre-flight | Windows mic access denied | `micDenied` | Open settings, Type instead |
| Pre-flight | Agent not ready | existing "My brain (Python) isn't running..." | none |
| Pre-flight | `ready.voice` is off | `voiceOff` ("Voice isn't set up yet. Run setup.bat, or type to me.") | Type instead |
| Agent | `mic_denied` | `micDenied` | Open settings, Type instead |
| Agent | `mic_not_found`, `mic_busy` | `micMissing` | Type instead |
| Timer | `micReady` | `micMissing` | Type instead |
| Agent | `stt_unavailable` | `voiceOff` | Type instead |
| Agent | `stt_failed`, `agent_exited`, `timeout` | `sttFailed` (with "I think you said: ..." when text exists) | Send it, Edit, Cancel (with text) or Type instead (without) |
| Result | `no_speech` or empty transcript | `didntHear` | none (auto-hide 6 s) |

All error bubbles use mood `confused`. Bubbles with actions are sticky. Clicking an action button focuses the overlay, which is acceptable because the user chose to click [D-5].

### 1.5 Concurrency rules

- **One session at a time.** A `KEY_DOWN` during `finalizing` is ignored. The key helper has already swallowed that L, so the user sees nothing for at most `FINAL_TIMEOUT`. This is rare and accepted.
- **Submission cancels the previous question.** `Conductor.ask` cancels any active request [F-8, FR-C6].
- **Permission questions block voice.** When the Conductor shows a `confirm` bubble, main sends `pause` to the key helper, and `resume` when the user answers or the request ends. While paused, L types normally [D-14, F-29].
- **Lessons.** Voice is allowed during a lesson. The transcript goes through `Conductor.ask`, like Ctrl+Shift+Space today [FR-T4].
- **Typed chat focused.** The helper treats Little Guy's own window as pass-through, so this state machine never sees `KEY_DOWN` [FR-T2].
- **Edit / Cancel after submit.** These belong to the Conductor's request, not to this machine. `voiceAction('edit')` calls `conductor.stop()` and then `openChat({ draft })`.

---

### 1.6 Hands-free (woken by name), added 2026-12-10

| From | Input | Guard | To | Effects |
|---|---|---|---|---|
| idle | WAKE | preflight ok | opening (`handsFree`) | openPanel (heading "Yes?" if only the name was said, else "Listening..."), startListen `wake: true`, timers, Esc armed |
| idle | WAKE | preflight not ok | idle | none (no error bubble out of nowhere) |
| opening/listening | KEY_UP | handsFree | same | none: no key started this session |
| opening/listening/finalizing | AGENT_RESULT | handsFree and (empty or "never mind") | idle | close quietly ("Okay, never mind.") |
| any | AGENT_RESULT | "never mind" (push-to-talk too) | idle | cancel, nothing sent |

The agent ends a hands-free session by itself after a pause, so it goes from
listening straight to AGENT_RESULT. Details: WAKE_WORD.md.

## 2. Effects and their implementations

| Effect | Implementation in `main/voice.ts` |
|---|---|
| `openPanel` | If `displayId !== overlays.petDisplayId`, call `overlays.movePetTo(displayId)` first. Then `overlays.sendVoice(displayId, { kind: 'open', sid, heading, cloud })` |
| `startListen` | `agent.request('voice.listen', { maxSeconds, vocabulary }, 10000)`. The returned id is stored; voice events with that id are routed here |
| `stopListen` | `agent.notify({ type: 'voice.stop', target: id })` |
| `cancelListen` | `agent.cancel(id)` |
| `micLive`, `text`, `heading` | `overlays.sendVoice(displayId, ...)` |
| `close(outcome)` | `sendVoice(close)`. For `cancel`, wait 600 ms (heading "Okay, never mind." visible) before sending |
| `pendingStatus(text)` | `overlays.toPet({ kind: 'status', state: 'thinking', text: pick(gotIt), asked: text, voice: { transcript: text } })` |
| `submit(text)` | `conductor.ask(text, undefined, { source: 'voice' })` |
| `showError(kind, partial?)` | `overlays.toPet({ kind: 'say', mood: 'confused', text, sticky, actions })` |
| `injectL` | `keyHook.injectL()` |
| `markDiscovered` | `appState.markVoiceDiscovered()` then `overlays.updateConfig(...)` so renderers stop the hint |
| `startTimer` / `clearTimers` | Real `setTimeout`s keyed by name and sid. Firing dispatches `TIMER`. All timers are cleared on entering `idle` or `off` |

---

## 3. Key filter (key helper hook thread)

This machine decides, synchronously inside the low-level hook callback, whether each key event reaches the user's app. Its design comes from Research Agent B [R-B2, R-B3, R-B7].

### 3.1 Diagram

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> IDLE: L down [modifier held, burst, blocked, ownWindow, disabled, paused] / pass through
  IDLE --> PENDING: L down [else] / swallow, SetTimer(holdMs or holdMsInTextFields)
  PENDING --> IDLE: L up / swallow, SendInput(L down, L up)
  PENDING --> SWALLOW_UNTIL_UP: other key down / swallow, SendInput(L down, L up, key down)
  PENDING --> PENDING: L down (auto-repeat) / swallow
  PENDING --> ACTIVE: WM_TIMER / emit ptt_down(ctx snapshot), start maxHold timer
  ACTIVE --> ACTIVE: L down (auto-repeat) / swallow
  ACTIVE --> IDLE: L up / swallow, emit ptt_up
  ACTIVE --> SWALLOW_UNTIL_UP: Esc down / swallow, emit ptt_cancel(escape)
  ACTIVE --> SWALLOW_UNTIL_UP: maxHold timer / emit ptt_cancel(max_hold)
  ACTIVE --> IDLE: lock, desktop switch, hook reinstall / emit ptt_cancel(reason)
  SWALLOW_UNTIL_UP --> SWALLOW_UNTIL_UP: L down (auto-repeat) / swallow
  SWALLOW_UNTIL_UP --> IDLE: L up / swallow
```

### 3.2 Rules

1. **Injected events** (`LLKHF_INJECTED`) always pass through, whoever injected them. This covers our own re-injections (tagged with `dwExtraInfo = 0x4C475054`, "LGPT"), the On-Screen Keyboard, Voice Access and AutoHotkey [R-B2].
2. **Modifier tracking.** The helper keeps its own set of physically held modifiers (L/R Shift, Ctrl, Alt, Win). It cannot rely on `GetAsyncKeyState` inside the hook [R-B3]. The set is cleared on unlock and desktop switch.
3. **Burst gate.** `lastPhysicalKeyDown` is updated for every non-injected key-down. An L arriving less than `BURST_GATE` after it passes through.
4. **Re-injection** uses `SendInput` with `wVk = 0x4C` and the original scan code, never `KEYEVENTF_UNICODE` [R-B2]. It is called synchronously inside the callback, so the injected events are queued before any later physical event [A-6].
5. **Esc** is swallowed only in `ACTIVE`. In every other state it passes through.
6. **maxHold** in the helper is a stuck-key safety net (60 s). `VoiceController` enforces the user-facing 30 s limit on its own [D-16].
7. **`inject_l` from main** (misfire in a text field, D-21) sends `L down, L up` tagged with the magic value. It is accepted only in `IDLE`.
8. **Context snapshot.** `ptt_down` carries `typing`, `fgRect` and `fgProcess` as read from the focus watcher's attributes at that moment.

### 3.3 Hook health

The hook is reinstalled (unhook, then hook) every 60 s while the state is `IDLE`, and on `WTS_SESSION_UNLOCK` and resume from sleep. This guards against Windows silently removing hooks that time out [R-B3]. A reinstall during `ACTIVE` is never scheduled. If one is forced (session change), `ptt_cancel(reinstall)` is emitted first.

---

## 4. Audio and recognition session (Python agent)

```mermaid
stateDiagram-v2
  [*] --> opening_mic: voice.listen request
  opening_mic --> capturing: stream started / emit started
  opening_mic --> failed: PortAudio error / error mic_denied, mic_not_found or mic_busy
  capturing --> capturing: 20 ms block / queue; every 32 ms emit level; every 100 ms feed engine; on change emit partial
  capturing --> tail: voice.stop notification
  capturing --> tail: maxSeconds reached / (result reason max_length)
  tail --> finalizing: 200 ms elapsed / close stream
  finalizing --> done: engine.finish() / result {transcript, reason, speechMs}
  finalizing --> failed: engine error / error stt_failed
  capturing --> cancelled: cancel / close stream, engine.abort()
  tail --> cancelled: cancel
  finalizing --> cancelled: cancel
  done --> [*]
  failed --> [*]
  cancelled --> [*]
```

Rules:

- **Exactly one terminal reply** per `voice.listen`, as for every request [F-9].
- **`no_speech`:** if the voiced duration (blocks above the adaptive floor or −45 dBFS, or engine VAD) is under `MIN_SPEECH`, the result is `reason: "no_speech"` with an empty transcript. The engine is not asked to finalize, which also avoids Whisper-style hallucinations on silence [R-A6].
- **Buffers** are dropped in a `finally` block in every terminal state [FR-P2].
- **`voice_busy`:** a second `voice.listen` while one is running fails immediately with `voice_busy`.
- **Cancellation** is checked between every queue read (`ctx.check()`), so a cancel is honored within one 20 ms block.

---

## 5. Panel presentation (renderer)

```mermaid
stateDiagram-v2
  [*] --> hidden
  hidden --> expanding: open(sid) / pause pet idle, FLIP from pet box
  expanding --> open: animation finished
  expanding --> collapsing: close(any) / reverse animation from current point
  open --> open: micLive / waveform active
  open --> open: level / envelope update
  open --> open: text / coalesce to next frame
  open --> open: heading / swap heading text
  open --> collapsing: close(outcome) / fade contents, shrink to pet box
  collapsing --> hidden: animation finished / restore pet (think if submit, idle otherwise), resume idle timers
```

| Outcome | Pet after collapse | Bubble |
|---|---|---|
| `submit` | Pops in, then `think` | Status bubble from `pendingStatus` or from the Conductor |
| `cancel` | Pops in, then `idle` | none |
| `misfire` | Pops in, then `idle` | none |
| `error` | Pops in, then `confused` (from the following `say` command) | Error bubble |

- Before `micLive` the waveform shows a flat dashed line. This tells the user the mic is not live yet [A-4].
- `level` and `text` updates never trigger React re-renders. They write to refs drawn on the next animation frame [R-C4].
- The rAF loop runs only between `open` and the end of `collapsing` [R-C4].
- With `prefers-reduced-motion: reduce`, `expanding` and `collapsing` are 120 ms opacity crossfades [R-C5].

---

## 6. Onboarding hint

```mermaid
stateDiagram-v2
  [*] --> undiscovered
  state undiscovered {
    [*] --> waiting
    waiting --> eligible: scheduled time reached
    eligible --> waiting: not idle (busy, bubble, drag, lesson, asleep, voice unavailable) / retry in 30 s
    eligible --> playing: idle / play hint animation (+ caption if first ever), hintShown()
    playing --> waiting: animation ended / schedule next (backoff)
    waiting --> waiting: session hint count = maxPerSession / stop scheduling this session
  }
  undiscovered --> discovered: first successful voice submission (markDiscovered)
  discovered --> undiscovered: Testing > Reset voice onboarding
  discovered --> [*]
```

- **Schedule** (SPEC §7): first hint after `firstAfterMs` of awake idle time since the very first launch, then after 5, 15 and 30 more minutes, then every 30 minutes, with at most `maxPerSession` per app session. Sleep time does not count.
- **Persistence:** `hintsShown`, `captionShown`, `lastHintAt` and `discovered` are in `state.json`, written by main on `hintShown()` and `markDiscovered()` [D-10].
- **Discovery** is defined as a voice transcript being **submitted** (`submit` effect), not merely the panel opening. A user who only triggered misfires has not yet discovered the full interaction.

---

## 7. Cancellation and error matrix (user view)

| When | User does / system event | Result |
|---|---|---|
| Within hold threshold | Releases L | "l" typed, nothing else |
| Within hold threshold | Presses another key | "l" then that key typed |
| Panel opening or listening | Presses Esc | "Okay, never mind." → collapse → idle. Esc not delivered to the app |
| Panel opening or listening | Releases within 300 ms, no words yet | Silent collapse; "l" typed if in a text field |
| Any voice phase | Ctrl+Shift+X | Session cancelled; existing stop clears bubbles |
| Any voice phase | Locks PC, switches desktop, unplugs the panel's display | Session cancelled |
| Listening | Speaks 25 s | Heading "Wrapping up..." |
| Listening | Speaks 30 s | Auto-finalize and submit |
| After release | Nothing recognized | `didntHear` bubble |
| After release | Engine fails with partial text | "I think you said: ..." with Send it / Edit / Cancel |
| After submission (thinking) | Clicks Cancel | Existing cancel |
| After submission (thinking) | Clicks Edit | Request cancelled, chat opens with the transcript |
| After submission | AI or network error | Existing error bubble; the question is in History |
| Before panel | Windows mic access off | `micDenied` bubble with Open settings |
| Before panel | Agent or engine unavailable | Existing agent message or `voiceOff` |
| Permission question showing | Holds L | L types normally (voice paused) |
