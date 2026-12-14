# TEST RESULTS: Voice interaction (V3)

Everything below was actually run. Anything not run says so, with the reason.
Base commit: `7b55a49` plus the uncommitted V3 changes. Date: 2026-12-10.
Machine: a Linux build workspace (no microphone, no Windows keyboard hook, no
Electron display). Windows-only checks are listed under "Not run yet".

## 1. Automated tests (TEST_PLAN.md section 2)

| Suite | Command | Result |
|---|---|---|
| Desktop unit tests (all) | `cd desktop && npm test` | **80 passed, 0 failed** (38 existing + 42 new) |
| Desktop typecheck | `cd desktop && npm run typecheck` | **Pass** (main, preload, shared, renderer, tests) |
| Desktop production build | `cd desktop && npx electron-vite build` | **Pass** |
| Agent unit tests (all) | `cd agent && pytest` | **231 passed, 0 failed** (136 existing + 95 new; includes one test that loads the real sherpa-onnx models when they are installed) |
| Static check of Windows-only code | `pyflakes keyhook.py lgagent/voice/*.py ...` | **Clean** |

New tests by area:

| ID | Area | File | Tests |
|---|---|---|---|
| UT-1 | Voice session reducer (every transition in STATE_MACHINE.md section 1) | `desktop/tests/voice.test.ts` | 22 |
| UT-2 | Key filter: tap, hold, rollover order, burst, modifiers, Esc, injected keys, blocked contexts, text-field threshold, max hold, reset, Right Ctrl trigger, config | `agent/tests/test_keyhook_filter.py` | 15 |
| UT-3 | Loudness math and voiced-audio counting | `agent/tests/test_voice_levels.py` | 6 |
| UT-4 | Voice session with fake mic and fake engine: levels, partials, 200 ms tail, no speech, max length, cancel closes mic and drops audio, mic errors, engine crash | `agent/tests/test_voice_session.py` | 8 |
| UT-5 | `voice.listen` over the real request loop: one terminal reply, cancel, no speech, busy, engine missing, `ready.voice` | `agent/tests/test_voice_protocol.py` | 6 |
| UT-10 | Engine choice order, vocabulary fixer (10 cases incl. no false fixes), real sherpa models stay quiet on silence and a hum and drop the audio after | `agent/tests/test_voice_engines.py` | 12 |
| UT-11 | Listen for my name: what counts as talking to him (22 phrases), name removal, speech-start checks, follow-up window, hand-off audio, ring buffer bound, hands-free end on pause, shared mic with push-to-talk, pause when another app has the mic | `agent/tests/test_voice_wake.py` | 47 |
| UT-12 | Hands-free reducer: WAKE, "Yes?", quiet failures, never mind, Esc | `desktop/tests/voice.test.ts` | 7 |
| UT-13 | Esc armed for hands-free (watched, not swallowed) | `agent/tests/test_keyhook_filter.py` | 1 |
| UT-6 | Waveform envelope | `desktop/tests/level.test.ts` | 5 |
| UT-7 | Hint schedule, eligibility, `state.json` parsing | `desktop/tests/hint.test.ts` | 4 |
| UT-8 | Voice settings defaults, `hint` pet fallback | `desktop/tests/logic.test.ts` | 2 |
| UT-9 | History `via: "voice"` | `desktop/tests/v2.test.ts` | 1 |

One existing test was updated: `test_configure_notification_has_no_reply` now
ignores the id-less `voice_status` broadcast (IMPLEMENTATION_PLAN.md section 7, #10).

## 2. Renderer smoke test (headless browser)

The production renderer bundle was loaded in headless Chrome with a fake
`window.littleGuy` API, then driven through a full voice session by sending
the same `lg:voice` and `lg:command` messages main sends. This checks the
panel, not the real Windows window or microphone.

| Check | Result |
|---|---|
| Panel expands from Little Guy, shows "Listening...", dashed line before the mic is live | Seen (evidence/panel-sequence.png) |
| Waveform follows the level readings; settled text dark, tentative text light blue | Seen |
| "Got it..." heading, final text, collapse back into Little Guy | Seen |
| Thinking bubble shows "You asked: ..." with **Edit** and **Cancel** | Seen |
| Mic-denied bubble with **Open settings** and **Type instead** | Seen (evidence/bubbles-and-hint.png) |
| Hint: Little Guy turns into the L keycap, then keycap + microphone; first-time caption | Seen |
| Chat box shows "Tip: hold L to talk instead" | Seen |
| Focus requests during the voice session | **0** (the only focus request came from opening typed chat afterwards, as designed) |
| `data-interactive` elements inside the panel | **0** (the overlay stays click-through) |
| Page errors / console errors | **0** |

Fonts differ from Windows (no Segoe on the test machine).

## 3. Not run yet (needs the Windows laptop)

| What | Why it matters | How |
|---|---|---|
| Spike S-1: speech engine speed and accuracy | Confirms the default engine and the timing budget (A-7) | `tools/voice_bench.py` (see SPIKE_RESULTS.md) |
| Spike S-2: the keyboard hook keeps typing exact | The tap/hold filter re-injects keys; this must never lose or reorder a letter (A-6) | TEST_PLAN.md K-1, K-2, K-4 in Notepad |
| Integration tests I-1 to I-14 | Real agent + helper + Electron | TEST_PLAN.md section 3 |
| Keyboard matrix K-1 to K-20 | Typing safety across apps | TEST_PLAN.md section 4.1 |
| Functional checks M-1 to M-13, including focus (M-4), privacy (M-6), onset clipping (M-7), Narrator (M-9) | Behaviour of the real window and microphone | TEST_PLAN.md section 4.2 |
| Regression R-1, R-2 | Typed chat and everything else unchanged | TEST_PLAN.md section 4.3 |
| Usability round 3 (U-1 to U-5) | The HCI hypotheses | TEST_PLAN.md section 5 |

Do not describe the feature as validated with users until section 5 has run.

## 4. Listen for my name: real models on synthetic speech (2026-12-10)

Real Moonshine-base model, real `WakeCore`, 184 synthetic utterances from 4
Piper voices (11.6 min) on the cloud workspace's x86 CPU. Not real voices,
not a real microphone, not the ARM laptop. Full table and caveats:
WAKE_WORD.md section 6.

| Utterances | Woke him |
|---|---|
| Called with a wake word plus a question | 37 / 40 (also 37 / 40 with all audio 25 dB quieter) |
| A wake word alone ("Hey.") | 0 / 12 |
| Mentions and sound-alikes | 0 / 48 |
| Ordinary questions | 0 / 60 |
| Wake word said to a person ("Hey, are you coming...") | 22 / 24 (expected) |

