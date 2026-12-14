# RESEARCH: Technical alternatives, comparisons and sources

Three research tracks were run in parallel on 2026-12-10: speech recognition (A), global keyboard push-to-talk (B), and overlay/animation architecture (C). Each finding below is marked:

- **Verified (doc):** read on an official or primary page that was fetched. The source is linked.
- **Verified (source):** read in library or Electron source code at the stated version.
- **Inferred:** reasoning from verified facts. Treat as a hypothesis until the spikes or tests in IMPLEMENTATION_PLAN.md confirm it.

R-IDs are cited throughout the other documents. Where the three tracks disagreed, section 4 records how the conflict was resolved.

---

## 1. Track A: Speech recognition

### Summary recommendation

Run a **local** speech model inside the existing Python agent, capture audio there with `sounddevice`, and stream levels and partial text to Electron. Pick the engine with a one-day measured spike (S-1) between **Moonshine Voice** (streaming), **sherpa-onnx** (streaming Zipformer) and **faster-whisper** (batch fallback). Keep an opt-in OpenAI path for teams that add a key [D-1, D-2].

### R-A1. The project's existing keys cannot transcribe audio

- The Claude API's content blocks for files are `document`, `image` and `container_upload`, and no audio type is listed. The docs index has no audio or speech page. **Verified (doc)**: [Claude Files API](https://platform.claude.com/docs/en/build-with-claude/files.md), [Claude docs index](https://platform.claude.com/llms.txt). The conclusion that the Anthropic key cannot do speech-to-text is **inferred** from those pages.
- The development machine has only `ANTHROPIC_API_KEY` set [F-3].
- ChatGPT-plan sign-in: the Codex auth page tells developers to keep using Platform API keys for general API calls, and the third-party "Sign in with ChatGPT" quickstart covers only eligible Responses API requests, with no mention of audio. **Verified (doc)**: [Codex authentication](https://learn.chatgpt.com/docs/auth), [Sign in with ChatGPT quickstart](https://developers.openai.com/siwc/quickstart). There is no documented, legitimate route to transcription with a plan token, so it is not used.

### R-A2. Cloud options (all need a new account or key)

| Option | Partials | Price (official page) | Notes |
|---|---|---|---|
| OpenAI Realtime, `gpt-live-transcribe` | Yes, deltas while speaking | $0.017/min | WebSocket `wss://api.openai.com/v1/realtime?intent=transcription`; mono PCM16 at 24 kHz; `prompt`, `keywords`, `delay`; turn detection must be null, so the client commits the buffer itself. **Verified (doc)**: [Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription.md), [model page](https://developers.openai.com/api/docs/models/gpt-live-transcribe.md) |
| OpenAI batch, `gpt-transcribe` | Streams text after upload | $0.0045/min | stdlib HTTP is enough; 25 MB limit; `whisper-1` and `gpt-4o-*-transcribe` are deprecated and shut down on 2027-02-26. **Verified (doc)**: [Speech to text](https://developers.openai.com/api/docs/guides/speech-to-text.md), [model page](https://developers.openai.com/api/docs/models/gpt-transcribe) |
| Deepgram Nova-3 / Flux | Yes | $0.0048-0.0065/min, $200 credit | Keyterm prompting extra. **Verified (doc)**: [Deepgram pricing](https://deepgram.com/pricing.md) |
| AssemblyAI streaming | Yes | Billed per session duration, $50 credit | **Verified (doc)**: [AssemblyAI pricing](https://www.assemblyai.com/pricing.md) |
| Azure, Google | Yes | not checked | Not investigated in depth; new cloud accounts and SDKs |

OpenAI API data privacy: not used for training unless opted in; abuse-monitoring logs kept up to 30 days; zero data retention needs prior approval. **Verified (doc)**: [Your data](https://developers.openai.com/api/docs/guides/your-data).

### R-A3. Local engines

| Engine | Partials | Status | Evidence |
|---|---|---|---|
| **Moonshine Voice** (`moonshine-voice`) | Yes, true streaming (`create_stream(update_interval=0.5)`, `add_audio`, line-changed callbacks) | v0.1.6 (Nov 2026), MIT, Windows x86-64 wheel, Python 3.8-3.12 listed; downloads models on first `load()` | **Verified (doc)**: [PyPI](https://pypi.org/project/moonshine-voice/), [repo](https://github.com/moonshine-ai/moonshine), [benchmarks](https://moonshine-voice.readthedocs.io/en/latest/using/benchmarks/) (latency goal under 200 ms; Mac-only numbers), [paper](https://arxiv.org/abs/2602.12241). Accuracy claims are the vendor's; no independent numbers were found |
| **sherpa-onnx** | Yes with streaming Zipformer; final-only with Parakeet or Whisper | v2.0.4 (Dec 2026), win_amd64 wheels, Python ≥3.7; hotwords on transducer models; streaming Zipformer int8 encoder 68 MB, RTF 0.062; Parakeet-TDT-0.6B-v2 int8 about 622 MB with punctuation | **Verified (doc)**: [PyPI](https://pypi.org/project/sherpa-onnx/), [install](https://k2-fsa.github.io/sherpa/onnx/python/install.html), [streaming models](https://csukuangfj.github.io/sherpa/onnx/pretrained_models/online-transducer/zipformer-transducer-models.html), [NeMo models](https://csukuangfj.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html), [hotwords](https://k2-fsa.github.io/sherpa/onnx/hotwords/index.html) |
| **faster-whisper** | No (batch on release) | v1.2.1 (Oct 2025); `initial_prompt`, `hotwords`, Silero VAD (`vad_filter`); ctranslate2 wheels for CPython 3.9-3.15 on Windows | **Verified (doc)**: [PyPI](https://pypi.org/project/faster-whisper), [repo](https://github.com/SYSTRAN/faster-whisper), [transcribe.py](https://raw.githubusercontent.com/SYSTRAN/faster-whisper/master/faster_whisper/transcribe.py), [ctranslate2](https://pypi.org/project/ctranslate2) |
| whisper.cpp | Pseudo-streaming by re-decoding | Third-party Python bindings | **Verified (doc)**: [repo](https://github.com/ggml-org/whisper.cpp) |
| Vosk | Yes | Small English model 40 MB, WER 9.85 (LibriSpeech clean) | **Verified (doc)**: [models](https://alphacephei.com/vosk/models). Rejected: accuracy |
| Windows `Windows.Media.SpeechRecognition` | Yes | Unpackaged apps cannot use it; dictation uses a remote service | **Verified (doc)**: [Speech recognition](https://learn.microsoft.com/en-us/windows/apps/develop/input/speech-recognition). Rejected: this app is unpackaged |
| Web Speech API in Electron | n/a | Electron stubs on-device availability as unavailable (PR #52955, in 42.10/43.5/44 beta); the cloud path has historically failed with `network` in Electron | **Verified (doc)**: [Electron PR #52955](https://releases.electronjs.org/pr/52955); network failure from a community Q&A mirror (not official). Rejected |

Latency on the target laptop is **unmeasured** for every engine. Estimates (faster-whisper `small.en` int8 about 0.7-2 s for a 5 s clip) are **inferred** from published CPU benchmarks [A-7]. This is why spike S-1 exists.

### R-A4. Network failure handling (cloud engines only)

Keep the whole utterance as PCM in memory (30 s × 32 KB/s ≈ 1 MB). On a socket error or a missing completion event, wrap it as WAV and make one batch `gpt-transcribe` call, then give up. **Inferred** design from R-A2's documented endpoints.

### R-A5. Audio capture and microphone permission

- `sounddevice` bundles PortAudio DLLs on Windows; `RawInputStream` needs no NumPy. **Verified (doc)**: [installation](https://python-sounddevice.readthedocs.io/en/latest/installation.html).
- Windows has a global "Let desktop apps access your microphone" switch that applies to all desktop apps. **Verified (doc)**: [Microsoft Support](https://support.microsoft.com/en-us/windows/turn-on-app-permissions-for-your-microphone-94991183-f69d-b4cf-4679-c98ca45f577a).
- `systemPreferences.getMediaAccessStatus('microphone')` works on Windows and reflects that global setting. **Verified (doc)**: [systemPreferences](https://electronjs.org/zh/docs/latest/api/system-preferences).
- Electron approves all permission requests unless a handler is set. **Verified (doc)**: [Security](https://www.electronjs.org/docs/latest/tutorial/security), [session](https://www.electronjs.org/docs/latest/api/session).
- Renderer capture alternative: AudioWorklet processing is the recommended approach, and `getUserMedia` errors are `NotAllowedError`, `NotFoundError` and `NotReadableError`. **Verified (doc)**: [web.dev](https://web.dev/articles/media/microphone-process.md.txt), [MDN getUserMedia](https://developer.mozilla.org/docs/Web/API/MediaDevices/getUserMedia). Whether `getUserMedia` works in a window that is shown inactive and never focused is **unverified**.
- Electron 45 ships Node 24.22.0, and Node's global `WebSocket` is stable since 22.4.0, so main could host a cloud socket without a dependency. **Verified (doc)**: [Electron 45 release](https://www.electronjs.org/blog/electron-45-0), [Node globals](https://nodejs.org/api/globals.html).

### R-A6. Design parameters from track A

Capture 16 kHz mono PCM16 in 20 ms blocks; feed engines in 100 ms batches; levels at about 30 Hz; partials at the engine cadence (0.5 s for Moonshine); 200-250 ms release tail; under 250 ms of voiced audio means "no speech"; 30 s maximum with a warning at 25 s; 3 s local finalize timeout; models downloaded at setup, not on first use; app names passed as vocabulary where the engine supports it (Whisper `initial_prompt`/`hotwords`, OpenAI `prompt`/`keywords`, sherpa hotwords; Moonshine has no documented biasing). All values are **inferred** design choices built on the verified knobs above.

### Track A comparison and recommendation

| Criterion | Moonshine | sherpa-onnx | faster-whisper | OpenAI Realtime |
|---|---|---|---|---|
| New account | No | No | No | Yes |
| Audio leaves device | No | No | No | Yes |
| Live partials (FR-L4) | Yes | Yes | No | Yes |
| Vocabulary biasing | Not documented | Hotwords (transducers) | Prompt + hotwords | Prompt + keywords |
| Maturity | Young | Mature | Mature, last release 2025 | Mature |
| Install burden | One wheel plus model download | Wheel plus model files | Wheel plus model | Websocket dependency in Python, or Node socket in main |
| Cost | Free | Free | Free | $0.017/min |

**Recommendation:** Moonshine as the expected default, sherpa-onnx as the same-slot alternative, faster-whisper as the no-partials fallback. Spike S-1 confirms or overrides this with measurements [O-1].

---

## 2. Track B: Global keyboard push-to-talk

### Summary recommendation

A `WH_KEYBOARD_LL` hook in a small dedicated Python helper process. The hook swallows a bare L, waits 300 ms (400 ms in text fields), re-injects taps with `SendInput`, and emits push-to-talk events for holds. Typing bursts, modified L, and blocked contexts pass through untouched. Bare L cannot work in elevated windows. An alternative non-swallowing trigger is offered as an option [D-3, D-12, D-19].

### R-B1. Why Electron `globalShortcut` cannot do this

Callbacks fire only when the shortcut is pressed; there is no key-up. **Verified (doc)**: [globalShortcut](https://www.electronjs.org/docs/latest/api/global-shortcut). On Windows, Chromium registers global shortcuts through `RegisterHotKey`. **Verified (source)**: [global_shortcut_listener_win.cc](https://chromium.googlesource.com/chromium/src/+/master/chrome/browser/extensions/global_shortcut_listener_win.cc). A registered hotkey is consumed as `WM_HOTKEY`, so registering a bare L would stop L reaching any app (**inferred** from [RegisterHotKey](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-registerhotkey)).

### R-B2. Suppression and re-injection

- A low-level keyboard hook may return nonzero to stop a key from reaching the target window. **Verified (doc)**: [LowLevelKeyboardProc](https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelkeyboardproc).
- `KBDLLHOOKSTRUCT` exposes `LLKHF_INJECTED` and `dwExtraInfo`, which lets the hook recognize its own injected events. **Verified (doc)**: [KBDLLHOOKSTRUCT](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-kbdllhookstruct), [KEYBDINPUT](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-keybdinput).
- `SendInput` inserts its events serially without interleaving other input, which is what keeps "l then o" in order. **Verified (doc)**: [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput). Calling it synchronously inside the hook is **inferred** to be safe [A-6].
- Re-inject as virtual key 0x4C with the original scan code, not as a Unicode packet, so IMEs and app shortcuts see a real L. **Inferred** from the `KEYEVENTF_UNICODE` semantics on the KEYBDINPUT page.

### R-B3. Hook reliability

- The hook runs on the installing thread, which must pump messages. **Verified (doc)**: [LowLevelKeyboardProc](https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelkeyboardproc).
- Windows has a `LowLevelHooksTimeout` (maximum 1000 ms on Windows 10 1709+). A hook that times out is silently removed, and the application cannot tell. **Verified (doc)**: same page; an archived Microsoft blog cites 300 ms and removal after repeated timeouts ([alejacma](https://learn.microsoft.com/en-nz/archive/blogs/alejacma/global-hooks-getting-lost-on-windows-7)).
- The callback runs before the async key state is updated, so the helper must track key state itself. **Verified (doc)**: LowLevelKeyboardProc.
- Low-level hooks have thread affinity; do minimal work in the callback. **Verified (doc)**: [Raymond Chen](https://devblogs.microsoft.com/oldnewthing/20150514-00/?p=45601).
- Design consequences (**inferred**): a callback budget under 5 ms typical and 50 ms worst case; periodic reinstall every 60 s while idle and on unlock.

### R-B4. Where to host the hook

| Host | Can suppress | Verdict |
|---|---|---|
| Thread inside the Python agent | Yes | Shares the GIL with 4 busy workers; an agent crash kills push-to-talk. Rejected |
| **Dedicated Python helper (ctypes)** | Yes | **Chosen.** Nearly idle GIL, uses the existing venv, no toolchain |
| C#/Rust helper | Yes | Most robust; needs a new toolchain and signing. Future option, same NDJSON protocol |
| `uiohook-napi` | No: events arrive asynchronously, too late to cancel | **Verified (doc)**: [issue #21](https://github.com/SnosMe/uiohook-napi/issues/21). Rejected for bare L |
| `node-global-key-listener` | Yes | Repository archived, stability reported as deteriorating. **Verified (doc)**: [repo](https://github.com/LaunchMenu/node-global-key-listener). Rejected |
| `iohook` | No | Last release 2022. Rejected |
| FFI hook in Electron main | Yes | Runs on the UI thread; jank risks silent unhooking (**inferred**). Rejected |

CPython's default thread switch interval is 5 ms. **Verified (doc)**: [sys](https://docs.python.org/3/library/sys.html). `pynput` can suppress events through `win32_event_filter` and is an acceptable alternative implementation. **Verified (doc)**: [pynput](https://pynput.readthedocs.io/en/latest/keyboard.html).

### R-B5. Elevated windows

`SendInput` and hooks are subject to User Interface Privilege Isolation: a normal process cannot inject into or see input for higher-integrity (Administrator) windows, and failures are silent. **Verified (doc)**: [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput), [UIPI](https://learn.microsoft.com/en-us/archive/blogs/vishalsi/what-is-user-interface-privilege-isolation-uipi-on-vista). Getting around it needs UIAccess (signed, installed under Program Files). **Verified (doc)**: [UIA security overview](https://learn.microsoft.com/windows/win32/winauto/uiauto-securityoverview). Not realistic for this prototype, so FR-A11 documents the limit.

### R-B6. Context detection (outside the hook)

- `GetGUIThreadInfo` returns the foreground thread's caret window, so a non-null `hwndCaret` signals a text field. **Verified (doc)**: [GetGUIThreadInfo](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getguithreadinfo).
- `SetWinEventHook` with out-of-context focus events delivers changes asynchronously on a thread with a message loop. **Verified (doc)**: [SetWinEventHook](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook).
- `SHQueryUserNotificationState` reports full-screen and D3D full-screen states. **Verified (doc)**: [QUERY_USER_NOTIFICATION_STATE](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/ne-shellapi-query_user_notification_state).
- Context is computed by a watcher thread and read by the hook as plain flags (**inferred** design). Detection will miss some canvas apps and games, so it adjusts the threshold rather than acting as a hard gate.

### R-B7. Timing conventions

- QMK's default tap/hold term is 200 ms, and its Flow Tap feature disables hold during fast typing (150 ms suggested). **Verified (doc)**: [QMK tap-hold](https://docs.qmk.fm/tap_hold). This is the precedent for the hold threshold and the burst gate.
- Discord has a push-to-talk release delay so the last syllable is not cut. **Verified (doc)**: [Discord Push to Talk](https://support.discord.com/hc/en-us/articles/211376518).
- Teams uses hold Ctrl+Space to talk temporarily. **Verified (doc)**: [Teams mute](https://support.microsoft.com/en-us/teams/meetings/mute-and-unmute-your-mic-in-microsoft-teams).
- Wispr Flow advises against standalone letters for push-to-talk and supports Caps Lock and mouse buttons. **Verified (doc)**: [Wispr Flow shortcuts](https://docs.wisprflow.ai/articles/2612050838-supported-unsupported-keyboard-hotkey-shortcuts).
- Windows keyboard repeat delay ranges from about 250 ms to 1 s. **Verified (doc)**: [SystemParametersInfoW](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-systemparametersinfow).
- Chosen values (**inferred**): hold 300 ms (400 ms in text fields), burst gate 250 ms, release tail 200 ms, misfire under 300 ms, helper safety net 60 s.

### R-B8. Conflicts with Windows shortcuts

Win+L locks the PC, Win+H opens voice typing, Win+Alt+K toggles mic mute in supported apps, and Ctrl+Space toggles the Chinese IME. **Verified (doc)**: [Windows keyboard shortcuts](https://support.microsoft.com/en-us/windows/keyboard-shortcuts-in-windows-dcc61a57-8ff0-cffe-9796-cb9706c75eec). The Copilot key sends Left Shift + Win + F23 and can be remapped to Right Ctrl. **Verified (doc)**: [Copilot key](https://support.microsoft.com/en-au/windows/understand-updates-to-the-copilot-key-on-windows-devices-e1411d5a-a0ab-49ec-8024-7e1ed268816b). Right Alt is AltGr on many European layouts, so it is a poor default (**inferred**).

### Deviations from "hold bare L anywhere" and why

| Deviation | Reason |
|---|---|
| L with any modifier passes through | Capital L, Ctrl+L and Win+L must keep working |
| L within a typing burst passes through | Zero typing latency inside words (R-B7) |
| No voice in elevated windows, UAC or the lock screen | UIPI and the secure desktop (R-B5) |
| No voice in full-screen apps, games, remote desktop, CJK IMEs, Sticky/Filter Keys | Different input semantics; risk of breaking them (R-B6) |
| No voice while Little Guy's own chat is focused | The user is typing to him; L must type |
| Longer threshold in text fields | Fewer false activations while writing |
| Taps in apps with an L tool arrive one key-press later; holding L there starts voice | Inherent to tap/hold on a letter key; `passThroughApps` covers apps where this matters |
| Optional alternative trigger (Right Ctrl, Caps Lock) | Prior art avoids bare letters (R-B7); useful where L cannot work |

---

## 3. Track C: Overlay and animation architecture

### Summary recommendation

Draw the panel inside the existing full-screen overlay renderer, morph it from Little Guy with a FLIP animation using the Web Animations API, draw the outline with seeded roughjs, draw the waveform on a canvas, and keep the overlay click-through and unfocused throughout [D-4, D-5].

### R-C1. No desktop blur is possible in this window model

The CSS blur filter applies only to a window's own web contents. **Verified (doc)**: [Custom Window Styles](https://electronjs.org/docs/latest/tutorial/custom-window-styles). `backdrop-filter` stops at the root element, so it cannot reach the desktop. **Verified (doc)**: [MDN backdrop-filter](https://developer.mozilla.org/en-US/docs/Web/CSS/backdrop-filter). `backgroundMaterial` (acrylic/mica) works only on Windows 11 22H2 and later and covers the whole window, which on a full-screen overlay would frost the entire monitor. **Verified (doc)**: [BaseWindow](https://electronjs.org/docs/latest/api/base-window); **verified (source)**: Electron v45 `native_window_views.cc`. Transparent windows on some Windows GPU drivers show black backgrounds (open issue). **Verified (doc)**: [electron#40515](https://github.com/electron/electron/issues/40515). Hence a 94%-opaque paper card.

### R-C2. Focus preservation

`showInactive()` shows a window without focusing it. **Verified (doc)**: [BaseWindow](https://electronjs.org/docs/latest/api/base-window). In the v45 source, `show()` activates the window and `showInactive()` does not; `setAlwaysOnTop` and `moveTop()` do not activate. **Verified (source)**. A `WS_EX_NOACTIVATE` window does not become foreground when clicked. **Verified (doc)**: [Extended Window Styles](https://learn.microsoft.com/en-us/windows/win32/winmsg/extended-window-styles). Toggling `setFocusable` on the existing overlay per session could move activation, and any clickable element would activate the window (**inferred**). Hence: no interactive elements in the panel, and no focus calls.

### R-C3. Morph technique

FLIP (First, Last, Invert, Play) with only `transform` and `opacity` keeps the animation on the compositor. **Verified (doc)**: [FLIP](https://aerotwist.com/blog/flip-your-animations/), [web.dev compositor-only properties](https://web.dev/articles/stick-to-compositor-only-properties-and-manage-layer-count). `Element.animate()` returns an `Animation` that can be reversed mid-flight. **Verified (doc)**: [MDN animate](https://developer.mozilla.org/en-US/docs/Web/API/Element/animate), [MDN reverse](https://developer.mozilla.org/en-US/docs/Web/API/Animation/reverse). View Transitions are available in Electron 45 (Chromium 156) but animate raster snapshots and cannot be reversed cleanly (**inferred**), so they are not used. **Verified (doc)**: [View transitions](https://developer.chrome.com/docs/web-platform/view-transitions), [Electron 45](https://www.electronjs.org/blog/electron-45-0).

### R-C4. Waveform and live text

- A canvas with one path per frame is far cheaper than updating dozens of SVG nodes (**inferred**).
- Envelope smoothing (attack 25 ms, release 200 ms, adaptive noise floor) is an **inferred** design.
- Live regions should exist before updates, and rapidly changing content should not be announced (`aria-live="off"`), so only "Listening" and the final transcript go to a hidden polite region. **Verified (doc)**: [MDN aria-live](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-live). Whether Narrator announces from a never-activated window is unverified.
- roughjs: a seed of 0 falls back to `Math.random()`, and 0 is the default, so the outline reshuffles on every redraw unless a nonzero seed is set. **Verified (source)**: roughjs 4.6.6 `bin/math.js`, `bin/generator.js`; [roughjs wiki](https://github.com/rough-stuff/rough/wiki). The project's `seedFor()` already handles this [F-16].
- SVG displacement filters are expensive; keep them on the small pet only. **Verified (doc)**: [Smashing Magazine](https://www.smashingmagazine.com/2021/09/deep-dive-wonderful-world-svg-displacement-filtering/).

### R-C5. Reduced motion

Windows' "Animation effects" setting maps to `prefers-reduced-motion: reduce`. **Verified (doc)**: [MDN prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion).

### R-C6. State ownership and timeouts

Key events, the agent and the Conductor all meet in main, while audio presentation lives in one renderer, so main owns the session as a pure reducer and every event carries a session id (**inferred**). Timeouts proposed: mic ready 2 s, panel open at most 1.2 s after release, final transcript 3 s.

### R-C7. Persistence and hint

`app.getPath('userData')` is the per-user app data folder (`%APPDATA%` on Windows). **Verified (doc)**: [app](https://www.electronjs.org/docs/latest/api/app). Writing to `customize/` would trigger a full reload [F-22]. The hint as SVG frames reuses `SpriteAnimator`; a true path morph would need hand-matched paths and a library (**inferred**). Schedule with backoff and a per-session cap (**inferred**).

### R-C8. Multi-monitor

Electron's `screen` API provides display matching in DIPs. **Verified (doc)**: [screen](https://www.electronjs.org/docs/latest/api/screen). Placing the panel on the foreground app's display is an **inferred** design choice [O-2].

---

## 4. Conflicts between tracks and how they were resolved

| Topic | Track positions | Resolution | Why |
|---|---|---|---|
| Where audio is captured | A: Python `sounddevice`. C: renderer AudioWorklet | **Python** [D-2] | The recognizer is local and in Python anyway; no PCM over IPC; no CSP or permission changes; avoids the unverified `getUserMedia`-in-unfocused-window risk. Cost: level events cross two process hops (a few ms, inferred) |
| When the mic opens | A: at L key-down, kept open 3 s after release. B: at activation. C: at key-down with a 150 ms arming delay | **At activation; closed after the 200 ms tail** [D-8] | The mic must not open on every bare L tap (privacy, and the Windows mic indicator would flash). Risk of clipping the first syllable is mitigated by making the waveform the "speak now" cue, and is measured in M-7 [O-3] |
| Too-short and maximum durations | A: 30 s max, warn at 25 s. B and C: 60 s max | **30 s user-facing**, 60 s helper safety net [D-16] | Instructions are short; bounded recording supports privacy |
| Where the hint state is stored | C: `userData/state.json`. Initial idea: repo-local folder | **userData** [D-10] | Per-user state does not belong in the repo, and `customize/` reloads on write |
| Panel display | C: foreground app's display | Adopted as default, kept open [D-15, O-2] | The answer will point into that app |

---

## 5. Sources

Grouped by track. Only pages that were fetched or seen in search results during the research are listed.

**Speech recognition (A)**
- OpenAI, Realtime transcription: https://developers.openai.com/api/docs/guides/realtime-transcription.md
- OpenAI, Speech to text: https://developers.openai.com/api/docs/guides/speech-to-text.md
- OpenAI, gpt-live-transcribe: https://developers.openai.com/api/docs/models/gpt-live-transcribe.md
- OpenAI, gpt-transcribe: https://developers.openai.com/api/docs/models/gpt-transcribe
- OpenAI, Your data: https://developers.openai.com/api/docs/guides/your-data
- Codex authentication: https://learn.chatgpt.com/docs/auth
- Sign in with ChatGPT quickstart: https://developers.openai.com/siwc/quickstart
- Claude Files API: https://platform.claude.com/docs/en/build-with-claude/files.md
- Claude docs index: https://platform.claude.com/llms.txt
- Deepgram pricing: https://deepgram.com/pricing.md
- AssemblyAI pricing: https://www.assemblyai.com/pricing.md
- moonshine-voice: https://pypi.org/project/moonshine-voice/ ; https://github.com/moonshine-ai/moonshine ; https://moonshine-voice.readthedocs.io/en/latest/using/benchmarks/ ; https://arxiv.org/abs/2602.12241
- sherpa-onnx: https://pypi.org/project/sherpa-onnx/ ; https://k2-fsa.github.io/sherpa/onnx/python/install.html ; https://k2-fsa.github.io/sherpa/onnx/faqs/diff-online-offline.html ; https://csukuangfj.github.io/sherpa/onnx/pretrained_models/online-transducer/zipformer-transducer-models.html ; https://csukuangfj.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html ; https://k2-fsa.github.io/sherpa/onnx/hotwords/index.html ; https://k2-fsa.github.io/sherpa/onnx/moonshine/index.html
- faster-whisper: https://github.com/SYSTRAN/faster-whisper ; https://pypi.org/project/faster-whisper ; https://pypi.org/project/ctranslate2
- whisper.cpp: https://github.com/ggml-org/whisper.cpp
- Vosk models: https://alphacephei.com/vosk/models
- Windows speech recognition: https://learn.microsoft.com/en-us/windows/apps/develop/input/speech-recognition
- Electron PR #52955 (Web Speech stub): https://releases.electronjs.org/pr/52955
- Chromium intent to ship, on-device Web Speech: https://groups.google.com/a/chromium.org/g/blink-dev/c/VNOok2dbmHM
- python-sounddevice installation: https://python-sounddevice.readthedocs.io/en/latest/installation.html
- Microsoft Support, microphone permissions: https://support.microsoft.com/en-us/windows/turn-on-app-permissions-for-your-microphone-94991183-f69d-b4cf-4679-c98ca45f577a
- MDN getUserMedia: https://developer.mozilla.org/docs/Web/API/MediaDevices/getUserMedia
- web.dev, processing microphone audio: https://web.dev/articles/media/microphone-process.md.txt
- Node.js globals: https://nodejs.org/api/globals.html

**Keyboard (B)**
- Electron globalShortcut: https://www.electronjs.org/docs/latest/api/global-shortcut
- Chromium global_shortcut_listener_win.cc: https://chromium.googlesource.com/chromium/src/+/master/chrome/browser/extensions/global_shortcut_listener_win.cc
- LowLevelKeyboardProc: https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelkeyboardproc
- KBDLLHOOKSTRUCT: https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-kbdllhookstruct
- SetWindowsHookExW: https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowshookexw
- SendInput: https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput
- KEYBDINPUT: https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-keybdinput
- RegisterHotKey: https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-registerhotkey
- RAWINPUTDEVICE: https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-rawinputdevice
- GetGUIThreadInfo: https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getguithreadinfo
- SetWinEventHook: https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook
- UIA threading: https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-threading
- UIA security overview: https://learn.microsoft.com/windows/win32/winauto/uiauto-securityoverview
- SystemParametersInfoW: https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-systemparametersinfow
- QUERY_USER_NOTIFICATION_STATE: https://learn.microsoft.com/en-us/windows/win32/api/shellapi/ne-shellapi-query_user_notification_state
- UIPI (archived Microsoft blog): https://learn.microsoft.com/en-us/archive/blogs/vishalsi/what-is-user-interface-privilege-isolation-uipi-on-vista
- Global hooks getting lost (archived Microsoft blog): https://learn.microsoft.com/en-nz/archive/blogs/alejacma/global-hooks-getting-lost-on-windows-7
- Raymond Chen, low-level hooks and thread affinity: https://devblogs.microsoft.com/oldnewthing/20150514-00/?p=45601
- Windows keyboard shortcuts: https://support.microsoft.com/en-us/windows/keyboard-shortcuts-in-windows-dcc61a57-8ff0-cffe-9796-cb9706c75eec
- Copilot key: https://support.microsoft.com/en-au/windows/understand-updates-to-the-copilot-key-on-windows-devices-e1411d5a-a0ab-49ec-8024-7e1ed268816b
- Teams push to talk: https://support.microsoft.com/en-us/teams/meetings/mute-and-unmute-your-mic-in-microsoft-teams
- Discord push to talk: https://support.discord.com/hc/en-us/articles/211376518
- Wispr Flow shortcuts: https://docs.wisprflow.ai/articles/2612050838-supported-unsupported-keyboard-hotkey-shortcuts
- QMK tap-hold: https://docs.qmk.fm/tap_hold
- pynput: https://pynput.readthedocs.io/en/latest/keyboard.html
- Python sys: https://docs.python.org/3/library/sys.html
- uiohook-napi issue #21: https://github.com/SnosMe/uiohook-napi/issues/21
- node-global-key-listener: https://github.com/LaunchMenu/node-global-key-listener

**Overlay and animation (C)**
- Electron 45 release: https://www.electronjs.org/blog/electron-45-0
- Electron Custom Window Styles: https://electronjs.org/docs/latest/tutorial/custom-window-styles
- Electron BaseWindow: https://electronjs.org/docs/latest/api/base-window
- Electron WebPreferences: https://www.electronjs.org/docs/latest/api/structures/web-preferences
- Electron Security: https://www.electronjs.org/docs/latest/tutorial/security
- Electron session: https://www.electronjs.org/docs/latest/api/session
- Electron systemPreferences: https://electronjs.org/zh/docs/latest/api/system-preferences
- Electron app: https://www.electronjs.org/docs/latest/api/app
- Electron screen: https://www.electronjs.org/docs/latest/api/screen
- Electron v45 source, native_window_views.cc: https://raw.githubusercontent.com/electron/electron/v45.0.0/shell/browser/native_window_views.cc
- Electron issue #40515: https://github.com/electron/electron/issues/40515
- Microsoft Extended Window Styles: https://learn.microsoft.com/en-us/windows/win32/winmsg/extended-window-styles
- MDN backdrop-filter: https://developer.mozilla.org/en-US/docs/Web/CSS/backdrop-filter
- Chrome View transitions: https://developer.chrome.com/docs/web-platform/view-transitions
- Aerotwist FLIP: https://aerotwist.com/blog/flip-your-animations/
- web.dev compositor-only properties: https://web.dev/articles/stick-to-compositor-only-properties-and-manage-layer-count
- MDN Element.animate: https://developer.mozilla.org/en-US/docs/Web/API/Element/animate
- MDN Animation.reverse: https://developer.mozilla.org/en-US/docs/Web/API/Animation/reverse
- MDN prefers-reduced-motion: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion
- MDN aria-live: https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-live
- Smashing Magazine, SVG displacement filtering: https://www.smashingmagazine.com/2021/09/deep-dive-wonderful-world-svg-displacement-filtering/
- roughjs wiki: https://github.com/rough-stuff/rough/wiki

The full per-track reports (with every VERIFIED/INFERRED marking) were the inputs to this document. Their conclusions are reproduced above; they are not shipped separately.
