# SPEC: Push-to-talk voice interaction (Little Guy V3)

Status: ready for implementation, pending spike S-1 (speech engine pick) in IMPLEMENTATION_PLAN.md.
Scope: Windows 10/11 desktop app in this repository. Labels ([F], [R], [D], [A], [O]) are explained in README.md. Registers are in sections 9 to 12.

---

## 1. Purpose and scope

### 1.1 Problem

In the second round of usability testing, all three participants tried to speak to Little Guy, even though the prototype only accepted typed instructions [A-5]. His anthropomorphic design suggests he can be talked to. The product offered no way to do that and gave no signal about it.

### 1.2 Goal

Let a user hold the **L** key, say an instruction, and release. Little Guy must then treat the spoken instruction exactly like a typed one: thinking, answers, pointing, drawings and guided lessons.

### 1.3 Success criteria for the feature (to be measured, not yet measured)

| ID | Criterion | How it is measured |
|---|---|---|
| SC-1 | A first-time user discovers voice input without being told, from the onboarding hint alone | Usability task U-1 in TEST_PLAN.md |
| SC-2 | A spoken instruction reaches the existing pipeline with the same result as typing it | Integration tests I-3 and I-4 |
| SC-3 | Normal typing is not disturbed: no lost, doubled or reordered characters | Typing soak test K-20 |
| SC-4 | The user's current app keeps keyboard focus during the whole voice interaction | Manual test M-4 |
| SC-5 | The microphone is open only while voice is intentionally active, and that is always visible | Manual test M-6 |
| SC-6 | Typed input keeps working exactly as before | Regression suite R-1 |

### 1.4 Non-goals for V3

- Little Guy speaking answers aloud (text to speech) [O-11].
- Languages other than English [A-3].
- macOS or Linux support for the L key. The key helper is Windows-only. On other platforms voice is disabled and nothing else changes.
- Wake words or always-listening modes. These conflict with the privacy requirements in FR-P.
- Voice commands that bypass the AI pipeline (for example "stop" as a spoken command). Cancellation is done with keys.

---

## 2. Current state (verified)

- Little Guy is an Electron 45 + React app with a Python child process for screen understanding and AI [F-1, F-2].
- He lives in one transparent, click-through, always-on-top window per monitor, shown without taking focus [F-4, F-5].
- Typed questions go: chat bubble, `lg:ask` IPC, `Conductor.ask`, then the Python `ask` handler. The handler replies with status events and then exactly one final result [F-7, F-9].
- Hotkeys use Electron `globalShortcut`, which only reports key presses, never releases [F-6, R-B1].
- The only AI key on the development machine is Anthropic's. The Claude API has no speech input [F-3, R-A1].
- The roadmap had already reserved voice input for "later" [F-25].

---

## 3. User experience walkthrough

The visual reference mockups were not available while writing this spec [A-1, F-35]. Section 5 describes the visuals from the written brief. Reconcile with the mockups before building final art [O-6].

### 3.1 Flow A: discovering voice (onboarding hint)

1. Little Guy is idle at the bottom of the screen. About a minute after he first launches, he squashes, poofs, and turns into a hand-drawn **L keycap** that presses down twice. A small **microphone** with sound arcs then pops out of the key. After about 3 seconds he poofs back into himself.
2. The first time this plays ever, a small bubble says **"Hold L to talk to me!"** for 4 seconds.
3. The hint repeats less and less often (section 7) and stops forever after the first successful voice question [D-11].
4. Until voice has been used once, the typed chat box shows a quiet footer line: **"Tip: hold L to talk instead"**. This is a second signifier, shown where the user is already trying to communicate.

### 3.2 Flow B: speaking an instruction (happy path)

1. The user is working in, for example, File Explorer. They press and **hold L**.
2. For the first 300 ms nothing visible happens and no "l" is typed. This is the hold threshold that separates holding L from typing it [D-12].
3. At 300 ms Little Guy **morphs into a centered panel** (300 ms expansion, slight overshoot). The panel is a paper card with a wobbly hand-drawn blue outline, a mic icon and the heading **"Listening..."**.
4. The microphone opens. When audio is flowing, the **waveform** at the bottom of the panel comes alive and moves with the user's voice. The waveform's appearance is the "go ahead and speak" cue [D-8].
5. As the user speaks, **words appear** in the panel. Settled words are dark. The newest words, which may still change, are blue and lighter.
6. The user **releases L**. Recording continues for 200 ms so the last syllable is not cut off. Then the mic closes, the waveform flattens, and the heading changes to **"Got it..."**.
7. The final transcript replaces the live text. The panel **shrinks back into Little Guy** (220 ms).
8. Little Guy plays his **think** animation. His status bubble shows **"You asked: where is the sort button"**, the same as for a typed question.
9. From here everything is the existing behavior: he walks over and points, answers, draws, or starts a lesson [D-7].

Keyboard focus stays in File Explorer the whole time. The user never clicks anything [D-5].

### 3.3 Flow C: changing your mind

- **While holding L:** press **Esc**. The panel says **"Okay, never mind"**, collapses, and nothing is sent. Esc is swallowed so it does not also close a dialog in the user's app [D-13].
- **Released by accident almost immediately** (under 300 ms after the panel opened, with no speech): the panel collapses silently. Nothing is sent and nothing is typed [D-21].
- **After release, while Little Guy is thinking:** the status bubble shows the existing **Cancel** button plus a new **Edit** button. **Edit** cancels the request and opens the typed chat box pre-filled with the transcript, so a misheard word can be fixed and sent with Enter. **Ctrl+Shift+X** also still cancels everything [D-13].

### 3.4 Flow D: something goes wrong

Section 4.6 lists every error case and the exact response. In every case Little Guy says what happened in one short sentence and offers a way forward, and typing always remains available.

---

## 4. Functional requirements

Priority: **P1** must ship in V3, **P2** should ship, **P3** nice to have.

### 4.1 Activation (FR-A)

| ID | Pri | Requirement |
|---|---|---|
| FR-A1 | P1 | Holding a bare **L** (no Shift, Ctrl, Alt, Win or AltGr) for at least `T_hold` (300 ms) starts a voice session. In a text field the threshold is `T_typing` (400 ms) [D-12, D-21]. |
| FR-A2 | P1 | A bare L **tap** (released before the threshold) is delivered to the focused app as a normal "l" key press. It must not be lost, doubled or reordered relative to surrounding keystrokes [D-3]. |
| FR-A3 | P1 | If another key goes down while L is still within the threshold, the "l" is delivered first and then that key, preserving typing order [D-3]. |
| FR-A4 | P1 | An L pressed within `BURST_GATE` (250 ms) of any other physical key-down passes straight through with no delay (fast typing) [D-12]. |
| FR-A5 | P1 | L with any modifier passes through untouched (capital L, Ctrl+L, Win+L lock screen, AltGr+L). |
| FR-A6 | P1 | Auto-repeat L key-downs during a hold are swallowed. Holding L never types "llll" outside the pass-through cases. |
| FR-A7 | P1 | Voice activation is **suppressed** (L behaves normally) when: Little Guy's own window is focused (typed chat or circle-to-ask); a permission (Allow / Don't allow) question is pending; the foreground app is full-screen or a game; the foreground is a remote desktop or VM console; a CJK input method is active; Sticky Keys or Filter Keys is on; the foreground process is on the `voice.passThroughApps` list; or `voice.enabled` is false [D-14]. |
| FR-A8 | P1 | Activation never moves keyboard focus or activates any Little Guy window [D-5]. |
| FR-A9 | P2 | An alternative trigger key can be configured (`voice.altKey`, default off). The recommended value is a hold of **Right Ctrl** alone. It is observed, never swallowed [D-19, O-9]. |
| FR-A10 | P3 | Double-clicking Little Guy toggles listening on, and a single click (or Esc) toggles it off. This is the fallback when the key helper is unavailable. It does move focus to the overlay, because it is a click [D-19]. |
| FR-A11 | P1 | Push-to-talk cannot work while an elevated (Administrator) window is focused. In that case L types normally and nothing breaks. This limitation is documented in the README [R-B5]. |

### 4.2 Listening (FR-L)

| ID | Pri | Requirement |
|---|---|---|
| FR-L1 | P1 | At activation, Little Guy morphs from his current position into a panel centered in the work area of the chosen display [D-4, D-15]. |
| FR-L2 | P1 | The microphone opens at activation, not before. Recording status is shown by the panel for the entire time the microphone is open [D-8]. |
| FR-L3 | P1 | The waveform reflects the real input level, updated at least 30 times a second, with visible movement for normal speech and near-flat lines for silence [D-2]. |
| FR-L4 | P1 | Recognized words appear progressively while the user speaks, at least every 500 ms when the engine provides partial results. If the active engine has no partial results, the panel shows "I'm all ears..." until the final transcript [D-1]. |
| FR-L5 | P1 | Text that may still change is styled differently from settled text (section 5.3). |
| FR-L6 | P1 | At 25 s of recording the heading changes to "Wrapping up...". At 30 s recording stops and the session finalizes as if L had been released. Keeping L held after that has no effect until it is released [D-16]. |
| FR-L7 | P1 | Little Guy's wandering, sleeping and onboarding hint are paused for the whole session. |
| FR-L8 | P2 | The current foreground app name (for example "Figma") is passed to the recognizer as a vocabulary hint when the engine supports it [R-A6]. |

### 4.3 Release and submit (FR-S)

| ID | Pri | Requirement |
|---|---|---|
| FR-S1 | P1 | On L release, recording continues for `RELEASE_TAIL` (200 ms), then the microphone closes. |
| FR-S2 | P1 | The final transcript is requested immediately. The panel waits at most `PANEL_WAIT` (1200 ms) for it, then collapses even if the final text has not arrived. The bubble then shows the latest partial text until the final text replaces it [D-6]. |
| FR-S3 | P1 | If the final transcript does not arrive within `FINAL_TIMEOUT` (3000 ms after release), the last non-empty partial is used. If there is none, it is a recognition failure (FR-E4). |
| FR-S4 | P1 | A non-empty final transcript is trimmed, capped at 2000 characters (the existing typed limit), and submitted with `Conductor.ask(text, undefined, { source: 'voice' })` [D-7]. |
| FR-S5 | P1 | After submission, the behavior is identical to a typed question: status bubbles with "You asked", think animation, results, pointing, drawings, lessons, permission questions and history [D-7]. |
| FR-S6 | P1 | The history entry for a voice question is marked `via: "voice"` [D-22]. |
| FR-S7 | P1 | The first successful submission marks voice as discovered and stops the onboarding hint permanently [D-10, D-11]. |

### 4.4 Onboarding (FR-O)

| ID | Pri | Requirement |
|---|---|---|
| FR-O1 | P1 | Until voice is discovered, the hint animation plays on the schedule in section 7, only when Little Guy is idle, awake, grounded, has no bubble, has no active request, is not being dragged, and no lesson is running. |
| FR-O2 | P1 | The discovered flag and hint counters persist across restarts [D-10]. |
| FR-O3 | P1 | The first hint ever shown includes the caption bubble "Hold L to talk to me!" [O-10]. |
| FR-O4 | P2 | Until voice is discovered, the typed chat bubble shows the footer tip "Tip: hold L to talk instead". |
| FR-O5 | P1 | Right-click > Testing > **Reset voice onboarding** clears the flag and counters, for running fresh usability sessions. |
| FR-O6 | P2 | If the key helper or microphone is unavailable, the hint does not play, because it would advertise something that cannot work. |
| FR-O7 | P2 | `voice.hint.enabled: false` disables the hint entirely. |

### 4.5 Cancellation and correction (FR-C)

| ID | Pri | Requirement |
|---|---|---|
| FR-C1 | P1 | Esc while listening cancels the session. Esc is swallowed. Nothing is submitted. The panel shows "Okay, never mind" for 600 ms and collapses [D-13]. |
| FR-C2 | P1 | Ctrl+Shift+X (existing stop hotkey) cancels a voice session at any stage, as well as any request it started. |
| FR-C3 | P1 | A release within `MIN_UTTERANCE` (300 ms after activation) with no detected speech is a misfire. It collapses silently, nothing is sent, and in a text field an "l" is typed, because the user most likely meant to type one [D-21]. |
| FR-C4 | P1 | After a voice submission, the status bubble offers **Edit** next to **Cancel**. Edit cancels the request and opens the chat box pre-filled with the transcript, with the cursor at the end. This is the only voice step that takes focus, and only on the user's explicit click [D-13]. |
| FR-C5 | P1 | Any voice session in progress is cancelled when the user locks the PC, switches desktops, a display is removed, or the overlay renderer crashes. |
| FR-C6 | P2 | A new voice session started while Little Guy is answering a previous question cancels that request. This matches the existing behavior for typed questions [F-8]. |

### 4.6 Errors (FR-E)

Each row lists Little Guy's mood, his line (exact copy is in section 6) and the recovery offered.

| ID | Pri | Condition | Detection | Response |
|---|---|---|---|---|
| FR-E1 | P1 | **No speech detected** | Less than `MIN_SPEECH` (250 ms) of voiced audio, or an empty final transcript | Panel collapses; pet `confused`; bubble `didntHear`; auto-hides after 6 s. Nothing submitted. |
| FR-E2 | P1 | **Microphone access denied** | Windows mic privacy is off (`systemPreferences.getMediaAccessStatus('microphone')` is `denied`), checked at activation; or the agent reports `mic_denied` | No panel (or panel collapses); pet `confused`; sticky bubble `micDenied` with buttons **Open settings** (opens `ms-settings:privacy-microphone`) and **Type instead** (opens chat). |
| FR-E3 | P1 | **No microphone / mic busy** | Agent reports `mic_not_found` or `mic_busy`, or no audio within `MIC_READY_TIMEOUT` (2000 ms) | Same as FR-E2 with copy `micMissing` and only **Type instead**. |
| FR-E4 | P1 | **Recognition failure** | Engine error, engine not installed, or no final and no partial text by `FINAL_TIMEOUT` | Pet `confused`; bubble `sttFailed` with **Type instead**. If partial text exists, show it as "I think you said: '...'" with **Send it**, **Edit** and **Cancel** (FR-S3). |
| FR-E5 | P1 | **Accidental activation** | Misfire (FR-C3) | Silent collapse. No error message, because the user did not intend anything. |
| FR-E6 | P1 | **Incorrect transcription** | The user sees it in the panel or in "You asked" | Esc while holding (FR-C1), or Edit / Cancel after release (FR-C4). |
| FR-E7 | P1 | **Network or AI failure after submission** | Existing error path in `Conductor.onTerminal` | Existing behavior (confused bubble with the error message). The transcript remains in history, so the question can be re-sent from History. |
| FR-E8 | P1 | **Agent not running** | `AgentBridge.state` is not `ready` | Existing message "My brain (Python) isn't running..." and no panel. |
| FR-E9 | P1 | **Cloud recognizer network failure** (only if a cloud engine is opted into) | WebSocket error or missing completion | One batch retry of the in-memory audio, then FR-E4 [R-A4]. |
| FR-E10 | P1 | **Key helper unavailable** | Helper fails to start or crashes 3 times in 60 s | Logged; HUD shows `voice: off (key helper)`; the hint stops; typed chat unaffected; FR-A10 fallback if enabled. |
| FR-E11 | P1 | **Speech engine not installed or failed to load** | `ready.voice` starts with `off`, or the agent reports `stt_unavailable` | No panel; pet `confused`; bubble `voiceOff` with **Type instead**. The hint does not play (FR-O6). |

### 4.7 Privacy (FR-P)

| ID | Pri | Requirement |
|---|---|---|
| FR-P1 | P1 | The microphone is opened only after an intentional activation (hold threshold passed) and closed at the end of the release tail, on cancel, or on any error. There is no pre-roll and no keep-open period [D-8]. |
| FR-P2 | P1 | Audio is never written to disk, logs or history. PCM buffers live in memory for the session and are released when it ends [D-9]. |
| FR-P3 | P1 | With the default local engine, audio never leaves the computer [D-1]. |
| FR-P4 | P1 | The panel is visible during the whole time the microphone is open. It cannot be hidden or made click-through-invisible while recording. |
| FR-P5 | P1 | The transcript is treated like typed text. It is sent to the configured AI provider and saved in `logs/history.jsonl`, the same as today [O-7]. |
| FR-P6 | P1 | The key helper never logs or transmits which keys were pressed. It only emits push-to-talk events. |
| FR-P7 | P2 | If a cloud engine is configured, the README and the first panel of the session say so ("Listening (cloud)"). |

### 4.8 Coexistence with typed input (FR-T)

| ID | Pri | Requirement |
|---|---|---|
| FR-T1 | P1 | Typed chat, Ctrl+Shift+Space, clicking Little Guy, circle-to-ask and lessons work exactly as before [SC-6]. |
| FR-T2 | P1 | While the typed chat box is focused, L types into it (Little Guy's own window is a pass-through context, FR-A7). |
| FR-T3 | P2 | A voice session started while the chat bubble is open (but not focused) closes the chat bubble first. |
| FR-T4 | P1 | Voice during an active lesson behaves like opening chat with Ctrl+Shift+Space during a lesson today: the question is asked normally [O-12]. |

---

## 5. Visual specification

All colors and fonts come from the existing theme [F-15]. Exact parameters are in section 7.

### 5.1 Panel

- **Placement:** centered in the work area (excluding the taskbar) of the display chosen by D-15.
- **Size:** width `clamp(420px, 40vw, 680px)`, height 220 px.
- **Surface:** `#FFFDF7` (theme `bubbleBackground`) at 94% opacity. A transparent Electron window cannot blur the desktop behind it, so there is no frosted-glass effect [R-C1, D-4].
- **Outline:** hand-drawn rounded rectangle generated with roughjs. Stroke `#002BFF` (theme `accent`), width 3, roughness 1.1, bowing 0.6, corner radius 28, fixed nonzero seed. A second, offset rough outline at 15% blue acts as a drawn shadow. A small set of pre-generated seeds may alternate at 8 fps for a "line boil" effect (P3).
- **Header row:** a hand-drawn mic glyph and the heading text in the drawing font (`draw.font`, "Segoe Print"), 16 px, `#002BFF`.
- **Transcript area:** 3 lines max, theme font at 20 px, line height 1.4. It is bottom-aligned, so new lines push old ones up, with a fade at the top.
- **Waveform:** bottom 56 px of the panel, full inner width.
- **No interactive elements** inside the panel: no buttons, links or inputs [D-5].

### 5.2 Waveform

- Canvas, 48 mirrored vertical bars (symmetric around a center line), 3 px rounded strokes in `#002BFF`.
- Each bar has fixed, pre-computed hand-drawn jitter: x within ±1.5 px, height within ±8%, tilt within ±3°.
- Bar heights follow a smoothed loudness envelope, with a slight per-bar phase offset so the wave appears to travel.
- Silence still shows a gentle 2 px ripple, so the panel never looks frozen while the mic is open.
- After release the bars ease down to flat over 200 ms.

### 5.3 Live transcript

- **Settled text** (stable prefix): theme text color `#2B2118`, full opacity.
- **Tentative text** (volatile tail): `#002BFF` at 55% opacity.
- On finalize, all text becomes settled with a 150 ms color transition.
- No typewriter effect on live text, since it already streams. The typewriter stays for Little Guy's speech bubbles.

### 5.4 Morph

- **Expand:** 300 ms, `cubic-bezier(0.34, 1.56, 0.64, 1)` (slight overshoot), animating from Little Guy's 96×96 box to the panel rectangle using transform and opacity only. Little Guy's sprite fades out and grows 1 to 1.3 over the first 120 ms, so he appears to dive into the panel. Panel contents fade in from 180 ms to 320 ms, so text is never shown stretched.
- **Collapse:** 220 ms, `cubic-bezier(0.55, 0, 0.75, 0)`. Contents fade out over the first 80 ms. Little Guy then pops in (160 ms, scale 0.85 to 1) and starts `think`.
- **Release during expansion:** the expansion animation reverses from its current point.
- **Reduced motion** (Windows "Animation effects" off): 120 ms crossfade, no scaling or travel [R-C5].
- If Little Guy is on a different display from the panel, he poofs there first using the existing poof effect, and the morph starts from his new position (D-15).

### 5.5 Onboarding hint art

New pet animation state `hint`, made of SVG frames in `customize/pets/little-guy/`, in the existing style: fill `#E2E2FF`, stroke `#002BFF` width 12, same wobble filter [F-14]. The animation is about 3.2 s and does not loop:

| Frames | Content | Duration |
|---|---|---|
| `hint-1` | Little Guy squashes | 150 ms |
| `hint-2` | Poof cloud | 150 ms |
| `hint-3`, `hint-4` | L keycap, up then pressed (×2) | 4 × 250 ms |
| `hint-5`, `hint-6` | Keycap with mic and one / two sound arcs (×3) | 6 × 250 ms |
| `hint-2` | Poof cloud | 150 ms |
| then | `idle` (via `"then": "idle"`) | |

The fallback for pets without this state is `wave` [D-11]. The art is a designer task. The implementing agent creates placeholder frames only (IMPLEMENTATION_PLAN.md task T-15).

---

## 6. Copy

Add these lists to `personality` in `customize/settings.jsonc`. Little Guy picks one line at random, as he does for existing lines. Little Guy's existing voice is curt and playful ("What is it now?"), so the defaults match it.

| Key | Default lines | Used in |
|---|---|---|
| `listening` | "Listening...", "Go on, I'm listening..." | Panel heading |
| `listeningNoPartials` | "I'm all ears..." | Transcript area when the engine has no partials |
| `wrappingUp` | "Wrapping up..." | Heading at 25 s |
| `gotIt` | "Got it...", "Okay..." | Heading after release |
| `cancelled` | "Okay, never mind." | Panel on Esc |
| `didntHear` | "I didn't catch that. Hold L and talk to me, or click me to type." | FR-E1 |
| `micDenied` | "I can't hear you. Microphone access is off for desktop apps in Windows settings." | FR-E2 |
| `micMissing` | "I can't find a microphone. You can still type to me." | FR-E3 |
| `sttFailed` | "My ears glitched. Try again, or type it." | FR-E4 |
| `voiceOff` | "Voice isn't set up yet. Run setup.bat, or type to me." | FR-E11 |
| `voiceHint` | "Hold L to talk to me!" | First hint caption |
| `voiceTip` | "Tip: hold L to talk instead" | Chat footer before discovery |

Button labels: **Open settings**, **Type instead**, **Send it**, **Edit**, **Cancel**.

---

## 7. Parameters (single source of truth)

| Name | Value | Where enforced | Source |
|---|---|---|---|
| `T_hold` | 300 ms | Key helper | R-B7, D-12 |
| `T_typing` | 400 ms (text field focused) | Key helper | R-B7, D-21 |
| `BURST_GATE` | 250 ms | Key helper | R-B7 |
| `MIN_UTTERANCE` | 300 ms after activation | VoiceController | R-B7 |
| `MIN_SPEECH` | 250 ms of voiced frames (level above −45 dBFS or engine VAD) | Agent | R-A6 |
| `RELEASE_TAIL` | 200 ms | Agent (after `voice.stop`) | R-B7 |
| `MIC_READY_TIMEOUT` | 2000 ms | VoiceController | R-C6 |
| `PANEL_WAIT` | 1200 ms after release | VoiceController | R-C6 |
| `FINAL_TIMEOUT` | 3000 ms after release (local engine); 8000 ms total with a cloud engine and batch retry | VoiceController | R-A6 |
| `WARN_AT` / `MAX_UTTERANCE` | 25 s / 30 s | VoiceController | R-A6, D-16 |
| Capture format | 16 kHz, mono, signed 16-bit PCM, 20 ms blocks | Agent | R-A5 |
| Level events | Every 32 ms (≈31 Hz), `rms` and `peak` in dBFS | Agent | R-A6 |
| Partial events | At most every 500 ms (engine cadence), coalesced to 1 per animation frame in the renderer | Agent, renderer | R-A6, R-C4 |
| Envelope | Attack τ 25 ms, release τ 200 ms; adaptive noise floor (10th percentile over 2 s, clamped −70 to −40 dBFS, start −55); normalize to −12 dBFS ceiling; exponent 0.6 | Renderer (`shared/level.ts`) | R-C4 |
| Expand / collapse | 300 ms / 220 ms (reduced motion: 120 ms crossfade) | Renderer | R-C3 |
| Hint schedule | First at 60 s of awake idle time after first launch; then after 5, 15 and 30 more minutes; then every 30 min; at most 4 per app session | Renderer hint scheduler, counters in main | R-C7, O-10 |
| Hint caption | First hint ever only, 4 s | Renderer | O-10 |
| Key helper restart | Up to 3 crashes per 60 s, then give up (FR-E10) | Main (`KeyHookBridge`) | mirrors F-9 |
| Hook reinstall | Every 60 s while not in a session, and on unlock/resume | Key helper | R-B3 |
| Helper `maxHoldMs` | 60 s stuck-key safety net (separate from the 30 s user-facing limit) | Key helper | R-B7 |

---

## 8. Settings schema additions

Add to `Settings` in `desktop/src/shared/settings.ts`, to `DEFAULT_SETTINGS`, and as a commented section in `customize/settings.jsonc`:

```jsonc
"voice": {
  "enabled": true,                 // false: L always types normally, no hint
  "key": "L",                      // single letter key held to talk
  "holdMs": 300,                   // T_hold
  "holdMsInTextFields": 400,       // T_typing; set to 0 to never listen while a text field is focused
  "burstGateMs": 250,
  "altKey": "",                    // "" (off) or "RightCtrl" | "CapsLock" (held alone, never swallowed)
  "passThroughApps": ["Photoshop.exe"], // process names where L is never intercepted
  "maxSeconds": 30,
  "showTip": true,                 // chat footer tip until voice is first used
  "hint": { "enabled": true, "firstAfterMs": 60000, "backoffMinutes": [5, 15, 30], "maxPerSession": 4 },
  "recognition": {                 // forwarded to the Python agent (configure message)
    "engine": "auto",              // "auto" | "moonshine" | "sherpa" | "faster-whisper" | "openai"
    "model": "",                   // engine-specific; empty = the engine's recommended English model
    "language": "en",
    "vocabulary": ["Little Guy", "Figma", "Blender", "File Explorer", "Brightspace"]
  }
}
```

`"auto"` picks the first installed local engine in the order decided by spike S-1. It never picks a cloud engine. `"openai"` is used only if explicitly set and `OPENAI_API_KEY` is present [D-1, O-8].

The new personality keys from section 6 go into `personality`. The new hotkey for FR-A10, if implemented, is `hotkeys.voiceToggle` (default empty).

---

## 9. Verified facts register (F)

Checked on 2026-12-09/10 against commit `7b55a49` (branch HEAD). Paths are relative to the repo root.

| ID | Fact | Evidence |
|---|---|---|
| F-1 | Desktop stack: Electron 45.0.0, React 19.3.1, TypeScript 7.0.2, electron-vite 6.0.0, Vite 8.3.4, roughjs 4.6.6, jsonc-parser 3.3.1. | `desktop/package.json`, `desktop/node_modules/electron/package.json` |
| F-2 | The Python agent runs as a child process started by `AgentBridge`, speaking NDJSON over stdin/stdout. Dependencies are `uiautomation`, `comtypes`, `mss` and `Pillow`. AI providers are called with the standard library HTTP client. The running interpreter is Python 3.12.2. | `desktop/src/main/agentBridge.ts`, `agent/requirements.txt`, `agent/lgagent/llm.py`, `logs/little-guy.log` ("ready" line) |
| F-3 | `agent/.env` has `ANTHROPIC_API_KEY` set and `OPENAI_API_KEY` empty. The agent reports `ai=anthropic:claude-sonnet-5-5`. (Only presence was checked; no values were read.) | `agent/.env`, `logs/little-guy.log` |
| F-4 | `OverlayManager` creates one transparent, frameless, `alwaysOnTop('screen-saver')`, `skipTaskbar`, `focusable: true` BrowserWindow per display, shown with `showInactive()`, with `setIgnoreMouseEvents(true, { forward: true })`. | `desktop/src/main/overlays.ts` `create()` |
| F-5 | The renderer makes the overlay catch the mouse only over elements marked `[data-interactive]`. A 1 s safety timer releases stale grabs. | `desktop/src/renderer/src/App.tsx` (`recheckInteractive`) |
| F-6 | Hotkeys are registered with Electron `globalShortcut` from `settings.hotkeys`: openChat, stop, pointAtCursor, circleToAsk. | `desktop/src/main/index.ts` `registerHotkeys()` |
| F-7 | Typed questions flow: `Bubble.onAsk` → `api.ask` → IPC `lg:ask` (trimmed, capped at 2000 chars) → `Conductor.ask` → `AgentBridge.request('ask')` → `App.ask` (fast UI Automation path or assistant loop) → status events → one terminal event → `Conductor.onTerminal`/`onResult` → `PetCommand`s. | `App.tsx`, `main/index.ts` `setupIpc()`, `main/conductor.ts`, `agent/lgagent/app.py` |
| F-8 | `Conductor.run()` cancels the active request before starting a new one. There is one active request at a time. | `main/conductor.ts` `run()` |
| F-9 | `AgentBridge` guarantees exactly one terminal event per request. Any non-terminal event with a pending id restarts that request's inactivity timer and is emitted as `'event'`. It restarts Python after a crash and gives up after more than 3 crashes in 60 s. | `main/agentBridge.ts` `onLine()`, `armTimer()`, exit handler |
| F-10 | The Python server runs handlers on a `ThreadPoolExecutor` with `max_workers=4`. `RequestContext` offers `status()`, `check()`, `confirm()` and cancellation. | `agent/lgagent/app.py` `build_server`, `agent/lgagent/server.py` |
| F-11 | `_ForegroundTracker` polls the foreground window every 250 ms and ignores the agent's and Electron's process IDs, so the "target app" survives Little Guy's windows being focused. | `agent/lgagent/platform/windows.py` |
| F-12 | The agent already uses ctypes Win32 calls, including `GetAsyncKeyState` polling every 25 ms in `wait_for_click`. | `agent/lgagent/platform/windows.py` |
| F-13 | Pet states are `idle, walk, fly, point, think, talk, happy, confused, drag, fall, sleep, wave` with a fallback chain. Animations with other names load with a warning unless listed in the pet's `fallbacks`. | `desktop/src/shared/pet.ts` |
| F-14 | Little Guy's art is SVG frames in a 96×96 box: fill `#E2E2FF`, stroke `#002BFF` width 12, with SVG filters for the wobbly edge. | `customize/pets/little-guy/pet.json`, `idle-1.svg` |
| F-15 | Theme defaults: accent and highlight `#002BFF`, bubble background `#FFFDF7`, text `#2B2118`, font Segoe UI Variable, radius 16. Drawing font "Segoe Print", sketch color `#002BFF`. | `desktop/src/shared/settings.ts`, `customize/settings.jsonc` |
| F-16 | roughjs is used through `rough.generator()` with deterministic seeds from `seedFor(id)`, producing SVG path data rendered by React. | `desktop/src/renderer/src/draw/ink.ts` |
| F-17 | `PetController` moves Little Guy with a CSS transform on rAF, and runs idle wander and sleep timers (`scheduleWander`, `idleTick`) gated by `busy` and state. | `desktop/src/renderer/src/pet/PetController.ts` |
| F-18 | `SpriteAnimator` swaps frames by `setTimeout` at each animation's fps. Non-looping animations can chain with `then`. | `desktop/src/renderer/src/pet/SpriteAnimator.ts` |
| F-19 | The speech bubble's `status` mode shows "You asked: ..." and a **Cancel** button that calls `stop`. Modes: chat, status, say, point, confirm, draw, history. | `desktop/src/renderer/src/components/Bubble.tsx` |
| F-20 | The chat input is a textarea. Enter sends and Shift+Enter adds a new line. | `Bubble.tsx`, `desktop/src/shared/keys.ts` |
| F-21 | Questions and final answers are appended to `logs/history.jsonl` as `{t, q, kind, a, topic}`. `logs/` is git-ignored. | `desktop/src/shared/history.ts`, `desktop/src/main/history.ts`, `.gitignore` |
| F-22 | `ConfigStore` watches `customize/` recursively and reloads every overlay on any change, except `permissions.jsonc`. | `desktop/src/main/config.ts` `watch()` |
| F-23 | The production CSP is `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' lg: data: blob:; font-src 'self' lg: data:`. | `desktop/src/renderer/index.html` |
| F-24 | IPC `lg:open` only opens `http(s)` URLs. | `main/index.ts` `setupIpc()` |
| F-25 | ROADMAP lists "Voice in/out (double-click is reserved for it)" under "Later". | `ROADMAP.md` |
| F-26 | Desktop tests use `node:test` (`npm test`, `desktop/tests/*.test.ts`). Agent tests use pytest with `MockAdapter` and a `Recorder` that captures protocol events. | `desktop/package.json`, `desktop/tests/`, `agent/tests/test_server.py` |
| F-27 | No app-state store exists. Persistent files are only `customize/` (user settings) and `logs/` (log and history). | `desktop/src/main/paths.ts` |
| F-28 | The renderer API is a narrow preload (`window.littleGuy`). Main sends `PetCommand`s on `lg:command`. | `desktop/src/preload/index.ts`, `desktop/src/shared/ipc.ts` |
| F-29 | Permission questions block a Python worker until `confirm.reply` arrives. A new `Conductor.run()` cancels the waiting request, which counts as "no". | `agent/lgagent/server.py` `confirm()`, `main/conductor.ts` |
| F-30 | `AgentBridge.candidates()` resolves the Python interpreter (settings path, `agent/.venv`, then `python`/`py -3`). | `main/agentBridge.ts` |
| F-31 | Right-click > Testing is an existing submenu (DPI test, element list, HUD, logs, history, DevTools). | `desktop/src/main/menu.ts` |
| F-32 | The overlay's `excludeFromCapture` setting hides Little Guy from screenshots and screen sharing. It is currently `false` in `customize/settings.jsonc`. | `overlays.ts`, `customize/settings.jsonc` |
| F-33 | The last commit is titled "updated vers based on user testing sessions" (2026-12-08). It added drawing, permissions and step checks. | `git show --stat HEAD` |
| F-34 | The production `Bubble` and `.board` styles are clean rounded cards with shadows. The hand-drawn identity comes from the pet art and roughjs drawings. | `desktop/src/renderer/src/styles.css` |
| F-35 | The design mockups were not in the attachment (text only) or in the repository. The only images in the repo are the pet SVGs and `desktop/resources/icon.png` and `tray.png`. | File listing |

## 10. Decisions register (D)

| ID | Decision | Why (details in RESEARCH.md / HCI_RATIONALE.md) |
|---|---|---|
| D-1 | Speech recognition runs **locally in the Python agent** behind a `SpeechEngine` interface. Candidate primary: Moonshine Voice streaming. Alternative: sherpa-onnx streaming. Fallback: faster-whisper batch on release. Spike S-1 picks the default. A cloud engine (OpenAI) is optional and opt-in only. | No speech-capable key exists [F-3, R-A1]. Privacy [FR-P3]. No cost. |
| D-2 | **Audio is captured in the Python agent** with `sounddevice` (PortAudio), not in the renderer. | Audio, recognizer and keys stay in one process. No PCM over IPC, no CSP change, no permission handler. Avoids the unverified risk of `getUserMedia` in a never-focused window [R-A5]. |
| D-3 | **L detection uses a `WH_KEYBOARD_LL` hook in a dedicated helper process** (`agent/keyhook.py`, ctypes, no new dependencies), spawned and supervised by Electron main. Taps are re-injected with `SendInput`. | `globalShortcut` has no key-up and would block typing L everywhere [R-B1]. A separate process keeps the hook away from the agent's busy GIL [R-B4]. |
| D-4 | The voice panel is rendered **inside the existing overlay renderer** of one display. No new window, no acrylic/mica, no blur. | Seamless morph, no new process, no new transparency bugs [R-C1, R-C2]. |
| D-5 | The panel has **no interactive elements**. The overlay stays click-through and is never focused during a voice session. | Focus preservation [R-C2]. |
| D-6 | **Electron main owns the voice session** in a `VoiceController`, built on a pure reducer in `desktop/src/shared/voice.ts`. The renderer owns only presentation. The agent owns only audio and recognition. | Key events, the agent and the Conductor all meet in main [R-C6]. |
| D-7 | The final transcript is submitted with `Conductor.ask(text, undefined, { source: 'voice' })`. Nothing downstream changes. | Reuse; identical behavior to typed questions [FR-S5]. |
| D-8 | The microphone opens at activation (threshold passed) and closes after the release tail. No pre-roll, no keep-open. The waveform starting is the cue to speak. | Privacy [FR-P1] over capturing the first 100-300 ms [O-3]. |
| D-9 | Audio is never persisted. Transcripts follow the typed-text path. | Privacy [FR-P2]; consistency [O-7]. |
| D-10 | Onboarding state lives in `app.getPath('userData')/state.json`, written atomically (temp file plus rename) by main. | Writing to `customize/` would trigger a full reload [F-22]; the repo is the wrong place for per-user state [R-C7]. |
| D-11 | The hint is a new pet animation state `hint` (SVG frames, `then: idle`, fallback `wave`), scheduled by the renderer's idle logic. | Reuses `SpriteAnimator`, fallbacks and hot reload [F-13, F-18]. |
| D-12 | Hold threshold 300 ms (400 ms in text fields), burst gate 250 ms, modified L always passes through. | Tap-hold precedent [R-B7]; avoids typing interference. |
| D-13 | Cancel: Esc while listening (swallowed), Ctrl+Shift+X at any time. Correction: **Edit** on the post-submit status bubble. | User control without interrupting the core flow [HCI §5]. |
| D-14 | Voice is suppressed in the contexts listed in FR-A7, including while a permission question is pending. | Avoids silently declining a pending permission question [F-29], and avoids clashing with games, remote sessions and IMEs [R-B6]. |
| D-15 | The panel appears on the display containing the user's foreground app (rectangle reported by the key helper). It falls back to Little Guy's current display. If they differ, Little Guy poofs over first. | The user is looking at their app, and the answer will point there [R-C8]. Alternative in O-2. |
| D-16 | 30 s maximum recording with a warning at 25 s, then automatic finalize. | Bounded recording (privacy), stuck-key safety, short instructions [R-A6]. |
| D-17 | New agent request `voice.listen` streams non-terminal `voice` events and ends with one terminal result. Release is a `voice.stop` notification. Cancel reuses the existing `cancel` notification. | Fits the existing exactly-one-terminal protocol and the bridge's inactivity timer [F-9]. |
| D-18 | Settings live in a new top-level `voice` section. `voice.recognition` is forwarded to the agent. | Matches the existing pattern for `agent` settings. |
| D-19 | An alternative trigger (`voice.altKey`) and a double-click toggle are optional (P2/P3), off by default. | Bare L cannot work everywhere (elevated windows) [R-B5]. |
| D-20 | Speech models are downloaded by `setup.bat` and loaded at agent start in a background thread, never on the first L press. | First-press latency [R-A6]. |
| D-21 | In text fields the threshold is longer (400 ms). A misfire there types the "l" the user probably meant. | Novice dwell times; avoids losing characters [R-B7]. |
| D-22 | History entries get an optional `via: "voice"` field. | Lets the team count voice vs typed use during evaluation without new logging. |
| D-23 | The agent's worker pool grows from 4 to 5. | A voice session holds a worker for its duration, alongside an ask and a click watcher [F-10]. |
| D-24 | The key helper is restarted by main like the agent (3 crashes in 60 s, then off). It exits when its stdin closes. | No orphaned keyboard hooks [R-B3]. |

## 11. Assumptions (A)

| ID | Assumption | If false |
|---|---|---|
| A-1 | The mockups match the written brief (centered translucent card, blue outlines, waveform at the bottom, text inside, L keycap plus mic hint). | Update section 5 and task T-15; no architecture change. |
| A-2 | Target hardware is a Windows 10/11 x64 laptop with a built-in or USB microphone and no GPU requirement. | Re-run spike S-1 on the real hardware. |
| A-3 | Instructions are English and 1 to 15 seconds long. | Choose a multilingual model; adjust `MAX_UTTERANCE`. |
| A-4 | Users wait for the panel and waveform before speaking, so opening the mic at activation does not clip words. | Measure in TEST_PLAN M-7; reconsider O-3. |
| A-5 | Round 2 usability observation: all three participants tried to speak to Little Guy. This comes from the brief and was not observed by the author of this spec. | HCI rationale wording changes; the design still holds. |
| A-6 | Calling `SendInput` synchronously inside the hook callback preserves typing order and does not re-enter the hook unsafely. This is inferred from documentation, not tested [R-B2]. | Spike S-2 catches it; fallback is a pynput-based filter or a compiled helper. |
| A-7 | A local streaming model gives a first partial within about 700 ms and a final within about 1 s of release on the target laptop. This is unmeasured. | Spike S-1 decides; fall back to the batch engine with the "I'm all ears..." panel. |
| A-8 | `moonshine-voice` installs and runs on Windows x64 with Python 3.12. The wheel exists and 3.12 is listed; installation is untested [R-A3]. | Use sherpa-onnx (wheels for newer Pythons too). |
| A-9 | The ACAD 325 slide references in HCI_RATIONALE.md match the slide numbers given in the brief. The slides themselves were not available. | Fix citations only. |
| A-10 | `systemPreferences.getMediaAccessStatus('microphone')` reflects the setting that also governs `python.exe`. Microsoft says the desktop-apps toggle applies to all desktop apps [R-A5]. | Rely on the agent's `mic_denied` error alone. |
| A-11 | Little Guy's overlay windows are owned by the Electron **main** process (`process.pid`), so the key helper can recognize "Little Guy is focused" by comparing the foreground PID with the PID that main sends in `config`. | Spike S-2 checks it; otherwise compare against the HWNDs main sends (`getNativeWindowHandle()`). |

## 12. Open decisions (O)

Each has a default so implementation is never blocked.

| ID | Question | Default in this spec | Alternatives and trade-off |
|---|---|---|---|
| O-1 | Which local engine is the default? | Decided by spike S-1 using the criteria in IMPLEMENTATION_PLAN.md. | Moonshine (true streaming, young) vs sherpa-onnx (mature, more assembly) vs faster-whisper (no partials). |
| O-2 | Which display shows the panel? | The foreground app's display (D-15). | Always Little Guy's display: simpler, no poof, but may appear on a monitor the user is not looking at. |
| O-3 | Open the microphone at L key-down (pre-roll) to avoid clipping the first syllable? | No (D-8). | Pre-roll captures early speech but flashes the Windows mic indicator on every bare L tap outside text fields. |
| O-4 | Listen at all while a text field is focused? | Yes, with a 400 ms threshold. | `holdMsInTextFields: 0` disables it: zero typing risk, but voice is unavailable while writing. |
| O-5 | Show a confirm step ("Send this?") after release? | No. Submit immediately and offer Edit/Cancel during thinking. | A review step improves accuracy control but adds a click and focus change to every voice question. |
| O-6 | Reconcile visuals with the mockups. | Section 5 as written. | Designer to update section 5 and supply hint art. |
| O-7 | Save voice transcripts to `history.jsonl` like typed questions? | Yes, marked `via: "voice"`. | Not saving is more private, but breaks History and re-asking. |
| O-8 | Offer a cloud engine? | Opt-in only (`engine: "openai"` plus key). | Possibly better accuracy for app names; costs money, needs a new account, and sends audio off the device. |
| O-9 | Ship the alternative trigger enabled? | Off. | Right Ctrl hold avoids all typing interference but is missing on many new laptops. |
| O-10 | Hint caption text and schedule. | Section 6 and 7. | Tune after usability round 3. |
| O-11 | Little Guy speaking answers aloud. | Out of scope. | Natural follow-up; needs its own privacy and interruption design. |
| O-12 | Voice during an active lesson: a normal question, or "Next"/"Back" commands? | Normal question (FR-T4). | Voice navigation of lessons is a separate feature. |
