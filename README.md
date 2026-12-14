# Little Guy

A desktop pet that teaches you software. Ask him where something is and he
walks over, points at it, and tells you what to do. Tutorials walk you through
multi-step tasks one click at a time.

```
little-guy/
├── setup.bat / start.bat     one-time setup, then launch
├── customize/                EVERYTHING YOU'LL TWEAK LIVES HERE (hot-reloads)
│   ├── settings.jsonc        behavior, colors, personality lines, hotkeys, AI
│   ├── context.md            notes about you, sent with every question
│   ├── connections.jsonc     MCP servers: Brightspace, iMessage, Gmail/Calendar/Slack/Notion
│   ├── pets/little-guy/      the character: pet.json + image frames
│   └── tutorials/            step-by-step lessons (.jsonc)
├── desktop/                  Electron + React: overlay, pet, bubble, animation
├── agent/                    Python: finds controls on screen (UI Automation + optional AI),
│                             speech-to-text, and keyhook.py (the hold-L key helper)
├── tools/                    helpers for making pets and spritesheets
└── docs/                     CUSTOMIZING.md, PROTOCOL.md
```

How it fits together: Electron draws Little Guy in a transparent, click-through
window on every monitor. When you ask something, Electron sends a JSON line to
the Python agent, which reads the app's accessibility tree (and, with an API
key, a screenshot), then replies with *where* to point in physical pixels.
Electron converts that to its own coordinates in exactly one place
(`desktop/src/main/coords.ts`) and decides *how* Little Guy gets there.

---

## Setup (Windows, once)

You need **Python 3.10+** (python.org, tick "Add to PATH") and **Node.js 22+**
(nodejs.org). Then double-click **`setup.bat`**, or in a terminal:

```bat
cd %USERPROFILE%\little-guy
setup.bat
```

It creates `agent\.venv`, installs Python packages, creates `agent\.env`, and
runs `npm install` in `desktop\` (this downloads Electron, ~100 MB).

**Optional AI:** open `agent\.env` and paste an Anthropic or OpenAI API key
(`ANTHROPIC_API_KEY=` or `OPENAI_API_KEY=`). Without it, Little Guy still works for any app that
exposes its buttons to accessibility (File Explorer, Settings, Office,
Notepad). The key adds "how do I..." understanding and the screenshot
fallback for Figma/Blender.

## Run

Double-click **`start.bat`** (or `cd desktop` then `npm run dev`).

He appears in the bottom-right corner. Then:

| Do this | What happens |
|---|---|
| Click him, or press **Ctrl+Shift+Space** | Chat bubble opens. Type "where is the sort button?" |
| Drag him | Moves him; he falls to the taskbar when dropped |
| Right-click him (or the tray icon) | Tutorials, customize, testing tools, quit |
| Hold **L**, talk, let go | Ask out loud (see "Talk to him") |
| **Ctrl+Shift+X** | Stop guiding (also cancels listening) |
| **Ctrl+Shift+P** | Points at your mouse cursor (DPI test) |

Before asking, click into the app you want help with. He remembers the last
app you used before clicking him.

To quit: right-click him > Quit, or the tray icon > Quit.

## Test it, layer by layer

Each layer can be tested alone, which makes problems easy to pin down.

**1. Python brain, no Electron** (fastest loop for matching):

```bat
cd agent
.venv\Scripts\activate
python cli.py --elements                 :: lists what accessibility sees (3 s to click into your app)
python cli.py "where is the new folder button"
python cli.py --tutorial explorer-new-folder
python cli.py --mock "sort"              :: fake screen, works anywhere
pytest                                   :: unit tests (fake screen, fake mic, fake keyboard)
```

`--elements` is the most useful command in this project. Run it against
Figma, Blender, Word and File Explorer before your demo; an app that lists
only a handful of elements needs the vision fallback or a scripted tutorial.

**2. Desktop logic, no Python:** `cd desktop` then `npm test` (geometry,
coordinate conversion, pet manifests, settings merge) and `npm run typecheck`.

**3. Overlay + DPI:** start the app, hover your mouse over something, press
**Ctrl+Shift+P**. His fingertip should land exactly on the cursor. Repeat at
100%, 125% and 150% (Settings > System > Display > Scale) and on a second
monitor. If he's off by a consistent factor, the DPI chain is wrong; see
"Troubleshooting".

**4. Whole flow:** open File Explorer, click Little Guy, ask "where is sort".
Then right-click him > Tutorials > Make a new folder.

**Debug views:** right-click > Testing > Toggle debug HUD, Open log file
(`logs/little-guy.log` has Python output too), Open DevTools.

## Talk to him (hold L)

Hold **L**, say what you need, let go. Little Guy turns into a listening
panel in the middle of your screen, shows the words as he hears them, then
shrinks back and answers exactly as if you'd typed it: pointing, lessons,
drawings and all. Until you've tried it, he now and then turns into an L key
and a microphone as a reminder.

| Do this | What happens |
|---|---|
| Tap L | Types "l", as always |
| Hold L (about a third of a second) | He starts listening; the waveform moves with your voice |
| Let go | He sends it and starts thinking |
| Esc while holding | Never mind: nothing is sent |
| **Edit** on his thinking bubble | Fix a misheard word and send it typed |

**Where L doesn't trigger (it just types):** with Shift/Ctrl/Alt/Win held,
in the middle of fast typing, in Little Guy's own chat box, in apps running
as Administrator (Windows doesn't allow it), in full-screen apps and games,
Remote Desktop, Chinese/Japanese/Korean input, with Sticky Keys or Filter
Keys on, while he's asking you to Allow something, and in apps listed in
`voice.passThroughApps`. In a text box you need to hold a little longer.

**Or just say his name.** "Little Guy, where's the export button?" works
without the key, and so do "hey", "yo", "dude", "bro", "dog" and "little
dude" at the start of what you say. "Hey Little Guy" on its own gets a "Yes?"
and he waits for the question. After he answers a spoken question, you can ask
a follow-up for 8 seconds without his name. He sends the question when you
pause, and "never mind" or Esc cancels. This is opt-in: he asks once, because
the microphone then stays on while he runs (Windows shows the mic icon). It
pauses during calls, full-screen apps and the lock screen. Turn it on or off
with right-click > Listen for my name. He wakes only when what you say
*starts* with a wake word, so "who's that little guy?" leaves him alone, but
"Hey, are you coming to dinner?" said to a person wakes him too. Details:
`specs/v3-voice-interaction/WAKE_WORD.md`.

**Privacy:** with push-to-talk, the microphone is on only while you hold the
key, and the panel is always visible while it is. Speech becomes text on this computer
(no account needed); audio is never saved. The text is treated like a typed
question (it goes to the AI and into History).

**Setup:** `setup.bat` installs the speech engine and downloads its model
once. If Windows blocks the mic: Settings > Privacy & security > Microphone >
"Let desktop apps access your microphone". Settings live under `"voice"` in
`customize/settings.jsonc`. For usability sessions: right-click > Testing >
Reset voice onboarding. Spec and test plan: `specs/v3-voice-interaction/`.

## Ask him anything (assistant mode)

With an API key, Little Guy also answers questions using `customize/context.md`
(notes about you) and your connections: Brightspace, iMessage, and Gmail,
Calendar, Slack and Notion through Composio. Anything that sends, creates or
changes something shows an **Allow / Don't allow** bubble first. Setup and
safety details: [docs/CONNECTIONS.md](docs/CONNECTIONS.md). Check it with
right-click > Connections > Test connections.

## Drawing to explain

When a picture helps, Little Guy draws while he talks, one beat at a time:

- **On your screen:** circles, boxes, arrows, highlights, underlines,
  checks, crosses, numbers and handwritten notes on real buttons. Try "what
  do these buttons do?" or "which of these should I use?". He walks to each
  thing as he draws it.
- **On a whiteboard card:** boxes and arrows for ideas that aren't on
  screen. Try "explain how git works" or "draw how DNS works".
- **Circle to ask:** press **Ctrl+Shift+D** (or right-click > Circle something
  to ask), draw around anything, then ask "what's this?" He gets the names of
  the controls you circled and, with vision on, a picture of just that part.

Skip jumps to the end, Replay draws it again, Got it or X clears it. Dragging
him out of the way keeps the drawing. Colors, speed and the hand-drawn look
are under `"draw"` in settings.jsonc; `"draw": { "enabled": false }` turns
drawing off.

## Customize

Short version (full guide in [docs/CUSTOMIZING.md](docs/CUSTOMIZING.md)):

- **Behavior, colors, words, hotkeys:** edit `customize/settings.jsonc`, save.
  Every option has a comment.
- **Your own character:** `python tools\new_pet.py my-pet`, set
  `"pet": { "name": "my-pet" }`, then replace the images in
  `customize/pets/my-pet/`. Use any mix of PNG, SVG, WebP, animated GIF, frame
  lists or spritesheets. Right-click > Customize > Preview pet animations
  shows every state live while you edit.
- **Tutorials:** copy a file in `customize/tutorials/`. Steps can find
  controls live (`"find": "New"`) or point at fixed spots (`"at"`) for apps
  that hide their buttons, with a `"fallback"` so demos never get stuck.
- **Code:** while `npm run dev` runs, saving renderer code hot-reloads;
  main-process changes restart the app automatically.

## Performance notes

- Movement is a single CSS `transform` per frame on one element, driven by
  `requestAnimationFrame` only while moving. Idle costs nearly nothing.
- Sprite frames swap on a timer at the animation's own fps; images are
  preloaded and decoded first. Breathing/bobbing is a CSS animation.
- Python only runs when you ask something. Accessibility lookups fetch all
  properties in one cached cross-process call.
- The overlay ignores the mouse except over Little Guy and his bubble, so
  your apps get every other click.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "My brain (Python) isn't running" | Run `setup.bat`. If it still fails, set `agent.python` in settings.jsonc to the full path of `agent\.venv\Scripts\python.exe`. Check `logs\little-guy.log`. |
| "Python keeps crashing" | Often the Microsoft Store "python" stub. Run setup.bat so the venv is used. |
| Points slightly off on a scaled display | Check the HUD shows `dpi per-monitor-v2`. Run the Ctrl+Shift+P test. Tell Claude which scale and monitor, with the log lines starting `[point]`. |
| Finds nothing in Figma / Blender | Expected without AI: their canvases hide controls. Add an API key, or use a scripted tutorial. For Chromium/Electron apps (Figma desktop, VS Code) the tree can be empty until accessibility turns on; try again after a few seconds. |
| Can't click things under the overlay | Shouldn't happen; if it does, Ctrl+Shift+X then report it. Apps running as Administrator ignore Electron's click-through forwarding. |
| Not visible in screen share / recording | `overlay.excludeFromCapture` is on. Set it to `false` while recording. |
| A hotkey doesn't work | Another app owns it; the log says which. Change it in settings.jsonc. |
| Holding L does nothing | HUD (right-click > Testing) shows `voice off (...)` with the reason. Run setup.bat for the speech engine. Not in Administrator windows or full-screen apps (by design). |
| "I can't hear you" | Windows Settings > Privacy & security > Microphone: turn on "Let desktop apps access your microphone". |
| Holding L in an app needs to stay that app's | Add its process name to `voice.passThroughApps`. |
| He wakes up when I'm talking to someone else | That's the short wake words ("hey", "yo", "dude"...). Remove them from `voice.wake.words`, or turn it off: right-click > Listen for my name. |
| Saying his name does nothing | HUD shows `name: ...` with the state: not asked yet, paused (another app has the mic, full screen, locked) or off. Start with "Little Guy" or a word plus a question; a lone "hey" is less reliable. |

The roadmap and test checklist are in [ROADMAP.md](ROADMAP.md).
