# Little Guy roadmap and test checklist

Tick boxes as you go (`[ ]` → `[x]`). Dates assume an early-December demo;
slide them to your real deadline.

**Built and tested in Claude's workspace:** Python agent (36 tests on a mock
screen), desktop logic tests, typecheck, production build, and the real
Electron app driven end to end (ask → Python → coordinates → walk → point,
hot reload, settings error reporting).
**Not yet tested on real Windows:** the UI Automation adapter
(`agent/lgagent/platform/windows.py`), DPI on scaled displays, click-through,
hotkeys and tray. Phase 1 is where those get proven.

---

## Phase 0: Get it running (today)

- [ ] Run `setup.bat` with no errors
- [ ] `start.bat` shows Little Guy bottom-right; tray icon appears
- [ ] `cd agent && .venv\Scripts\activate && pytest` passes
- [ ] `cd desktop && npm test && npm run typecheck` pass
- [ ] Turn on the HUD (right-click > Testing > Toggle debug HUD). It should say
      `windows-uia | dpi per-monitor-v2`. If not, send Claude `logs\little-guy.log`.
- [ ] `git init` and commit, so every later change is a reviewable diff

## Phase 1: Overlay and DPI proof (week of Nov 11)

The biggest unknown. Nothing else matters if pointing is off.

- [ ] Ctrl+Shift+P lands on the cursor at **100%** scaling
- [ ] ... at **125%**
- [ ] ... at **150%**
- [ ] ... on a second monitor (if you have one), including one with a different scale
- [ ] ... after changing scale while the app is running (overlays rebuild)
- [ ] Clicks pass through everywhere except Little Guy and his bubble
- [ ] Typing in the chat box works; Escape closes it
- [ ] Drag, drop, gravity feel right; adjust `behavior` until they do
- [ ] Movement is smooth (no stutter crossing the screen)
- [ ] Idle CPU: Task Manager shows Little Guy under ~1% while idle
- [ ] Stays on top of a full-screen browser and over the taskbar edge
- [ ] Check an app run as Administrator (Task Manager): note whether clicks pass through
- [ ] Decide: keep the full-screen overlay approach (current), or note issues for a small-window variant

## Phase 2: Real targeting with accessibility (Nov 16-22)

- [ ] `python cli.py --elements` against: File Explorer, Settings, Notepad, Word, Figma, Blender. Write down element counts and lookup times (`elapsedMs`) per app
- [ ] Ask 20 realistic questions in File Explorer; log hits/misses in a table (question, expected, got, score)
- [ ] Fix misses by adding `SYNONYMS` in `agent/lgagent/matching.py` or tuning `matching.confidentScore`
- [ ] Explorer tutorial ("Make a new folder") works start to finish live
- [ ] Write one more live tutorial for an app from your interviews
- [ ] Lookup latency feels OK (target: under 500 ms before he starts walking)
- [ ] Note apps where the tree is empty → those need Phase 4 or scripted steps

## Phase 3: Make him yours (in parallel, any time)

- [ ] Sketch the character; decide style (vector / pixel / painted)
- [ ] `python tools\new_pet.py <name>` and switch `pet.name`
- [ ] Draw in this priority order: **idle → point → walk → think → talk**, then the rest
- [ ] Set `pointer` so the pink dot in the preview sits on the fingertip
- [ ] Tune `size`/`scale` so he's readable but not in the way
- [ ] Write his personality lines and pick the theme colors
- [ ] Try `movement: "fly"` and `"teleport"`; pick the one that fits the character

## Phase 4: AI + vision (stretch, Nov 23-29)

- [ ] Add `ANTHROPIC_API_KEY` to `agent\.env`; HUD shows `ai anthropic:...`
- [ ] "How do I ..." questions in Explorer/Word get sensible picks (`source: ai-pick` in the log)
- [ ] Figma: try 10 questions; record how often vision is right (`source: vision`)
- [ ] Blender: same
- [ ] Measure latency and cost per question; try a faster model in `agent.ai.model` if slow
- [ ] For each demo step that's unreliable, add a scripted `fallback`

## Phase 5: Demo and user study (Dec 1 onward)

- [ ] Pick 2 comparable tasks (A and B) in your demo app
- [ ] Each task has a tutorial with scripted fallbacks; run each 5 times with no failure
- [ ] Prepare a written/video tutorial for the same tasks (the baseline)
- [ ] Counterbalance: half do A with Little Guy + B with tutorial, half the reverse; alternate order
- [ ] Measure: completion time, app switches, completed (y/n), errors/retries, confidence (1-5)
- [ ] Set `overlay.excludeFromCapture: false` before recording or screen sharing
- [ ] Record a backup demo video
- [ ] Label scripted behavior honestly in the presentation; show one live lookup separately

## Assistant and connections (in parallel)

- [ ] Fill in `customize/context.md` (paste ChatGPT's "what you remember about me")
- [ ] Add an API key to `agent\.env` (Anthropic or OpenAI)
- [ ] Install Tailscale on this laptop, same account as the Mac
- [ ] Right-click > Connections > Test connections: Brightspace and iMessage show OK
- [ ] Add `COMPOSIO_API_KEY`, then ask about your calendar and approve Google via the link
- [ ] Same for Gmail, Slack, Notion
- [ ] Ask 10 real questions; note wrong answers and slow ones (log shows each tool call)
- [ ] Try a write ("text X ..."): confirm the Allow bubble shows exactly what will be sent
- [ ] Decide per server: keep `"writes": "confirm"` or make some `"block"`

## Drawing (circles, whiteboard, circle to ask)

- [ ] Ask "what do these buttons do?" in File Explorer: circles land exactly on the buttons at 100%, 125% and 150% scaling
- [ ] Ask "explain how git works": the whiteboard card is readable and doesn't cover the bubble
- [ ] Ctrl+Shift+D, circle part of an app, ask "what's this?": the answer is about what you circled
- [ ] Try it in an app that hides its buttons (Figma, a game): vision should still help
- [ ] Drag him mid-drawing: drawing and narration keep going; Skip, Replay, Got it, X all behave
- [ ] Second monitor: marks appear on the monitor the app is on
- [ ] Tune `"draw"` in settings.jsonc (speed, roughness, colors) until it feels right
- [ ] Note any drawing that's wrong or slow (the log shows `draw_on_screen: N marks, dropped [...]`)

## Later (after the class)

- [ ] Clarifying question when two matches tie ("the Export in File or in the toolbar?")
- [ ] Return keyboard focus to your app when the chat closes
- [ ] Automatic step verification (watch UI Automation events instead of pressing Next)
- [ ] AI-planned multi-step lessons for any "teach me X" without a written tutorial
- [x] Voice in: hold L to talk (V3, `specs/v3-voice-interaction/`). Still to check on the laptop: spikes S-1/S-2 and TEST_PLAN.md
- [ ] Voice out: Little Guy reads answers aloud (spec O-11)
- [ ] Voice follow-ups from the spec: panel on Little Guy's monitor vs your app's (O-2), mic pre-roll (O-3), review-before-send (O-5), cloud engine (O-8), Right Ctrl trigger on by default (O-9)
- [ ] Act mode: Little Guy clicks for you, with confirmation for every action
- [ ] Rive or Lottie animations for richer characters
- [ ] Drag between monitors
- [ ] macOS adapter (PyObjC + Accessibility API); test overlay behavior on Mac
- [ ] Packaging: PyInstaller for the agent + electron-builder installer; DPI awareness via manifest
- [ ] Settings window so non-developers can customize without editing JSON
