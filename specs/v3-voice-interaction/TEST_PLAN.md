# TEST PLAN: Voice interaction

This plan covers automated tests, integration tests, manual functional checks and a usability evaluation (usability round 3). Nothing here has been run yet. Results go into `specs/v3-voice-interaction/TEST_RESULTS.md` as they are produced, with dates, build commit and the machine used. Record what actually happened. A test that was not run is recorded as "not run" with the reason.

Test IDs: **UT** unit, **I** integration, **K** keyboard, **M** manual functional, **R** regression, **U** usability.

---

## 1. Environments

| Name | What | Used for |
|---|---|---|
| CI / any OS | `npm test`, `npm run typecheck`, `pytest` with fakes | UT |
| Target laptop | The Windows laptop used for the project, with the built-in microphone, at 100% and 125% display scale | I, K, M, R, U |
| Second monitor (if available) | Any external display | M-5 |
| Quiet room and noisy room | Normal office room; a room with background talk or music | M-7, U |

The `debug.showHud` and `debug.logProtocol` settings help with I and M tests. Turn `logProtocol` off for usability sessions.

---

## 2. Automated tests (UT)

| ID | Target | File | Checks |
|---|---|---|---|
| UT-1 | Voice reducer | `desktop/tests/voice.test.ts` | Every non-ignored cell of STATE_MACHINE.md §1.3; guards (misfire, partial non-empty); stale sid dropped; `markDiscovered` only with `submit`; `injectL` only for misfires in text fields; all timers cleared on entering `idle` |
| UT-2 | Key filter | `agent/tests/test_keyhook_filter.py` | Tap re-injects L down/up; hold emits `ptt_down` then `ptt_up`; rollover injects L before the other key; auto-repeat swallowed in PENDING/ACTIVE/SWALLOW; modifiers, injected, burst, blocked, ownWindow, paused all pass through; Esc only swallowed in ACTIVE; text-field threshold; max-hold safety; `inject_l` only in IDLE |
| UT-3 | Levels | `agent/tests/test_voice_levels.py` | dBFS of silence, full-scale square, −12 dBFS sine (±0.5 dB); voiced-frame counting with an adaptive floor |
| UT-4 | Voice session | `agent/tests/test_voice_session.py` | With `FakeCapture` + `FakeEngine`: tail captured after stop; `max_length`; `no_speech` under `MIN_SPEECH`; cancel within one block; buffers released; engine `abort()` on cancel |
| UT-5 | Voice protocol | `agent/tests/test_voice_protocol.py` | Exactly one terminal per `voice.listen`; `voice_busy`; `voice.stop` with an unknown target is ignored; `ready.voice` present |
| UT-6 | Envelope | `desktop/tests/level.test.ts` | Silence near 0; −12 dBFS near 1; attack and release time constants; floor adapts within 2 s |
| UT-7 | Hint scheduler | `desktop/tests/hint.test.ts` | First delay 60 s; backoff 5, 15, 30 min, then 30 min; per-session cap; never when discovered or unavailable; eligibility rules |
| UT-8 | Settings and pet | `desktop/tests/logic.test.ts` | Voice defaults merge; `hint` falls back to `wave` |
| UT-9 | History | existing history tests + new | `via: "voice"` round-trips; old entries without `via` parse |
| UT-10 | Existing suites | all existing tests | Still pass (regression) |

---

## 3. Integration tests (I), target laptop

Run with the real key helper, agent and engine unless noted.

| ID | Scenario | Steps | Expected |
|---|---|---|---|
| I-1 | Happy path | Focus File Explorer. Hold L, say "where is the sort button", release | Panel opens about 300 ms after key-down; waveform moves; words appear; panel collapses; "You asked: where is the sort button"; Little Guy walks to and points at Sort |
| I-2 | Same as typed | Type the I-1 transcript in the chat box | Same final action as I-1 (point at Sort) |
| I-3 | Assistant answer | Hold L, "what's on my calendar today" (with connections configured) | Same answer flow as typed: wide answer bubble, Reply |
| I-4 | Lesson | Hold L, "how do I make a new folder" | Lesson starts as it would when typed, with Next/Back, and click-to-advance works |
| I-5 | Mic denied | Turn off Windows Settings > Privacy > Microphone > "Let desktop apps access your microphone". Hold L | No panel; `micDenied` bubble; **Open settings** opens the Windows microphone page; turn it back on; voice works without restarting |
| I-6 | No speech | Hold L for 2 s silently, release | `didntHear` bubble; nothing submitted; no history entry |
| I-7 | Engine missing | Rename the model folder; restart | HUD shows `voice: off (...)`; hold L gives `voiceOff`; hint does not play; typed chat works |
| I-8 | Agent crash mid-session | While holding L, kill `python.exe main.py` | Panel collapses; `sttFailed` bubble; agent restarts; next voice session works |
| I-9 | Permission pending | Ask by typing for something that needs Allow (for example, sending a message). While the Allow bubble shows, hold L in Notepad | L types normally (voice paused); after answering, voice works again |
| I-10 | Cancel during thinking | Voice-ask a question that needs AI, click **Cancel** while thinking | Existing cancel; no answer appears |
| I-11 | Edit | Voice-ask, click **Edit** while thinking | Request cancelled; chat opens with the transcript, cursor at end; Enter sends it |
| I-12 | Max length | Hold L and talk for 35 s | "Wrapping up..." at 25 s; finalizes at 30 s; the question is submitted; releasing later does nothing |
| I-13 | Multi-monitor | Little Guy on monitor 1, Explorer on monitor 2. Hold L | Little Guy poofs to monitor 2; panel centered on monitor 2 (D-15) |
| I-14 | Lock during session | While holding L, press Ctrl+Alt+Del and choose Lock | Session cancelled; after unlock, no stuck state; L types normally |

---

## 4. Manual functional checks

### 4.1 Keyboard (K), from Research Agent B's matrix [R-B7]

Run in Notepad unless stated. "Exact" means the text is character-for-character what was typed.

| ID | Scenario | Expected |
|---|---|---|
| K-1 | Type "hello all lola lol" slowly and fast, 10 times | Exact text every time |
| K-2 | Rollover: "lo" (o down before l up), "l" + Shift, "l" + Space, "l" + Backspace | L before the next key; no stuck keys |
| K-3 | Word-initial "l" after a 1 s pause, released at about 150 / 290 / 310 / 450 ms | Taps type "l"; holds start voice (400 ms threshold in Notepad, a text field) |
| K-4 | Hold L 2 s | No "llll"; voice runs; release submits |
| K-5 | Hold L, press Esc | Cancelled; Esc not delivered (an open Notepad dialog stays open) |
| K-6 | Shift+L, Ctrl+L in a browser address bar, AltGr+L on a layout that uses it | Untouched (capital L; address bar focuses; special character) |
| K-7 | Excel cell not in edit mode; an app with an L tool (Figma: tap L, then hold L); VS Code | Tap reaches the app; holding L starts voice (documented trade-off) |
| K-8 | Chrome textarea, Word, Teams chat | Text-field threshold applies; K-1 to K-4 hold |
| K-9 | Little Guy's chat box focused | L types into it; no voice |
| K-10 | Task Manager > Run new task (elevated) | L types; no voice; nothing stuck |
| K-11 | Full-screen video or game; Remote Desktop window | L passes through |
| K-12 | Japanese or Chinese IME active | L passes through; composition unaffected |
| K-13 | On-Screen Keyboard "l" | Passes through |
| K-14 | Sticky Keys on | Normal L behavior; no voice |
| K-15 | Agent busy (several parallel asks with screenshots) while typing | No visible typing lag; hook still active afterwards |
| K-16 | Sleep and resume the laptop | Voice works after resume (hook reinstalled) |
| K-17 | Kill Electron while holding L | Keyboard normal; helper process gone |
| K-18 | NVDA or Narrator running | L taps still work for the screen reader |
| K-19 | Keyboard repeat delay at shortest and longest | Same behavior |
| K-20 | 10-minute typing soak of normal prose in Notepad with the helper running, then diff against the source text | Zero lost, doubled or reordered characters |

### 4.2 Functional and visual (M)

| ID | Check | Expected |
|---|---|---|
| M-1 | Morph | Expand 300 ms with overshoot, from Little Guy's position; collapse 220 ms into Little Guy; no text visible while stretched |
| M-2 | Release during expansion | Animation reverses smoothly from the current point |
| M-3 | Visual style | Outline is hand-drawn `#002BFF`, does not jitter frame to frame, matches the pet's style; panel is centered in the work area, not under the taskbar |
| M-4 | **Focus preservation** | Type in Notepad, hold L, speak, release. The caret is still in Notepad and the next typed character goes there. Repeat with a menu open in Explorer: the menu stays open during voice |
| M-5 | Click-through | During a voice session, clicking anywhere under the panel reaches the app below |
| M-6 | **Privacy** | (a) Windows mic-in-use indicator appears only while the panel shows; (b) tapping L 20 times outside text fields never shows the indicator; (c) no new `.wav`/`.pcm`/audio files in the repo, `%TEMP%` or userData after 10 sessions; (d) `logs/little-guy.log` contains no key codes; (e) with the default local engine, a network monitor (Resource Monitor > Network) shows no traffic from `python.exe` during a voice session other than the following ask |
| M-7 | Onset clipping | Say a 10-phrase list starting to speak the instant the panel appears, then starting before it appears. Record how many first words are lost in each case (informs O-3) |
| M-8 | Reduced motion | Windows Settings > Accessibility > Visual effects > Animation effects off: crossfade only |
| M-9 | Narrator | With Narrator on, a voice session announces "Listening" and the final transcript (record whether it works; it is unverified [R-C4]) |
| M-10 | Edit flow | Same as I-11, checking that the chat box takes focus only after clicking Edit |
| M-11 | Hint | Reset onboarding (Testing menu); wait about 60 s idle: hint plays with caption; it does not play while a bubble is open, while dragging, while asleep or during a lesson; after one voice question it never plays again, including after restart |
| M-12 | Performance | DevTools Performance during a 10 s session: no renderer long tasks over 50 ms; idle CPU with no session back to its previous level (README target: under about 1%) |
| M-13 | Noisy room | Repeat I-1 with background talk or music; record transcript accuracy |

### 4.3 Regression (R)

| ID | Check |
|---|---|
| R-1 | Typed chat (click Little Guy and Ctrl+Shift+Space), History, New topic, circle-to-ask (Ctrl+Shift+D), lessons with step checks, drawings, permission bubbles, text size menu, settings hot reload all behave as before |
| R-2 | With `voice.enabled: false`: no helper process running, L always types, no hint, no chat tip |

---

## 5. Usability evaluation (round 3)

### 5.1 Goals and hypotheses

Round 3 checks whether V3 fixes the round 2 breakdown (participants tried to speak and could not) [A-5], without creating new problems. Each hypothesis has a pre-registered criterion. These are targets for judging the design, not predictions of the outcome.

| ID | Hypothesis | Measure | Supported if |
|---|---|---|---|
| H-1 | Users discover voice from the hint without being told | U-1: unprompted voice use within the task window | At least 3 of 5 participants use voice unprompted |
| H-2 | Users understand that Little Guy hears them while they speak | U-2 think-aloud remarks; post-task question | Majority report knowing he was listening; no participant keeps talking after release expecting more recording |
| H-3 | Voice questions succeed as often as typed ones | U-2 task success, voice vs typed | Voice success rate is not lower than typed for the same tasks (descriptive comparison only) |
| H-4 | Users can recover from a misheard question | U-3 recovery success and time | At least 4 of 5 recover (Esc, Cancel or Edit) without help |
| H-5 | L does not disturb normal typing | U-5 unintended activations; typing errors attributable to the helper | Zero lost characters; at most 1 unintended activation per participant |
| H-6 | The interaction feels in character and approachable | U-4 adjective selection and interview | Recurrent positive themes outweigh negative ones in the thematic summary |

With 5 participants this is a formative evaluation. Results describe these participants. They are not statistical evidence of the general population.

### 5.2 Participants

- 5 participants (round 2 had 3), matching the project's target users: people who need help using desktop software. Prefer participants who did **not** take part in round 2, so discovery is genuine. If a round 2 participant is included, analyze them separately.
- Screening: comfortable using a Windows laptop; English; no requirement to have used voice assistants.

### 5.3 Setup

- Target laptop with Little Guy in a clean state: Testing > **Reset voice onboarding**, history cleared (Testing > Clear chat history), `logProtocol` off.
- Apps: File Explorer and one creative app used in round 2 (for example Figma).
- Screen and audio recording only with consent. Set `overlay.excludeFromCapture: false` so the recording includes Little Guy [F-32].
- Facilitator script printed; facilitator does not mention voice or the L key until U-2.

### 5.4 Tasks

| ID | Task | Facilitator instructions | Data collected |
|---|---|---|---|
| U-1 | **Discovery** (8 min) | "Use Little Guy to help you with these three things in File Explorer: find how to sort files by date, create a new folder, find where your Downloads are." Do not mention voice. Make sure the first hint plays during the session (Little Guy idle about 60 s after start) | Whether and when voice is first used; number of hints seen before first use (from `state.json`); attempts to speak without holding L; think-aloud comments |
| U-2 | **Voice use** (8 min) | If voice was not discovered, explain: "You can hold the L key and talk to him." Then: "Using your voice, ask him two things in Figma: how to add a frame and where the share button is." | Task success; time from key-down to answer; transcript errors; think-aloud about listening feedback; Single Ease Question (1-7) after each task |
| U-3 | **Recovery** (4 min) | Ask the participant to say an instruction with one deliberately wrong word ("where is the sport button") and then fix it | Which recovery they use (Esc, Cancel, Edit, re-ask); success; time |
| U-4 | **Reflection** (5 min) | Short interview: "How did you know you could talk to him?", "How did you know he was listening?", "How did it feel to talk to him?", "Would you rather type or talk, and when?", "How comfortable were you with the microphone?" Then pick 3 adjectives from a printed list (balanced positive and negative, for example: friendly, annoying, fast, slow, clear, confusing, playful, distracting, trustworthy, creepy) | Quotes; adjective counts |
| U-5 | **Typing check** (3 min) | Ask the participant to type a provided 3-sentence paragraph (containing several L words) into Notepad | Diff against the source text; unintended voice activations |

### 5.5 Measures summary

| Measure | Source |
|---|---|
| Unprompted discovery (yes/no, time, hints seen) | U-1 observation, `state.json` |
| Task success (voice and typed) | U-1, U-2 observation |
| Time from key-down to Little Guy's action | Screen recording timestamps |
| Transcript accuracy (exact, key terms correct) | `logs/history.jsonl` (`via: "voice"`) compared with what was said |
| Recovery success and method | U-3 observation |
| SEQ ratings | U-2 |
| Unintended activations and typing errors | U-5 |
| Themes | U-1 to U-4 think-aloud and interview, coded by two team members if possible |

### 5.6 Ethics and data handling

- Informed consent covering screen recording, audio recording and use for the course assignment. Participants can stop at any time.
- Little Guy itself stores no audio [FR-P2]. Session recordings (if consented) are stored on the team's private drive and deleted after grading. Transcripts in `logs/history.jsonl` are cleared after each participant.
- Report participants as P1 to P5; no names.

### 5.7 Analysis and reporting

- Per hypothesis, report the observed counts against the criterion in §5.1, with the caveat about sample size.
- Compare discovery with round 2: in round 2, 3 of 3 tried to speak and none could. In round 3, record how many tried to speak, how many succeeded unprompted, and how many needed the hint or the facilitator.
- List new problems found (for example misfires, hint confusion, clipping), each with severity (cosmetic, minor, major, blocker) and a proposed next iteration change.
- Do not claim improvement beyond what was observed.

---

## 6. Traceability: success criteria to tests

| Success criterion (SPEC §1.3) | Tests |
|---|---|
| SC-1 Discovery from the hint | U-1, M-11, UT-7 |
| SC-2 Same pipeline as typing | I-1 to I-4, UT-1 |
| SC-3 Typing undisturbed | K-1 to K-20, U-5, UT-2 |
| SC-4 Focus preserved | M-4, M-5, M-10 |
| SC-5 Mic only while active and visible | M-6, UT-4, I-6, I-12 |
| SC-6 Typed input unchanged | R-1, R-2, UT-10 |
