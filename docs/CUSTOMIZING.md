# Customizing Little Guy

Everything in `customize/` hot-reloads: save a file and the running app
updates within a quarter second. If something is invalid, Little Guy says
what and where in his bubble and keeps using the last good version, so you
can't break him by experimenting.

Where to change what:

| I want to change... | Edit |
|---|---|
| Speed, wandering, gravity, sleep, movement style | `customize/settings.jsonc` > `behavior` |
| Bubble colors, font, corner radius, highlight color | `settings.jsonc` > `theme` |
| What he says (greetings, "found it", errors) | `settings.jsonc` > `personality` |
| Size of the pet | `settings.jsonc` > `pet.scale` (or `size` in pet.json) |
| The character's look and animations | `customize/pets/<name>/` |
| Lessons | `customize/tutorials/*.jsonc` |
| Bubble shape, layout, CSS animations | `desktop/src/renderer/src/styles.css` |
| What happens when (flow) | `desktop/src/main/conductor.ts` |
| How he moves (paths, easing) | `desktop/src/renderer/src/pet/PetController.ts` |
| How controls are matched to questions | `agent/lgagent/matching.py` (`SYNONYMS` is easy to extend) |

---

## 1. Making your own pet

```bat
python tools\new_pet.py my-pet
```

Then in `settings.jsonc`: `"pet": { "name": "my-pet" }`. Open the live preview
with right-click > Customize > Preview pet animations, and start replacing
files in `customize/pets/my-pet/`.

### The states

Little Guy switches between these automatically. Only `idle` is required.
Anything missing borrows from a similar state (shown as "uses ..." in the
preview), so start with one drawing and add more as you go.

| State | When | Falls back to |
|---|---|---|
| `idle` | resting (**required**) | |
| `walk` | moving around | idle |
| `fly` | moving when `movement` is `"fly"` | walk |
| `point` | arrived at a target | idle |
| `think` | searching / thinking / looking | idle |
| `talk` | speaking a message | idle |
| `happy` | tutorial finished | idle |
| `confused` | couldn't find something, errors | idle |
| `wave` | chat opens | happy |
| `drag` | being dragged | idle |
| `fall` | dropped, falling | drag |
| `sleep` | nobody around for a while | idle |

### pet.json

```jsonc
{
  "name": "Dino",
  "size": { "width": 96, "height": 96 },   // on-screen size (scale in settings multiplies it)
  "pointer": { "x": 0.94, "y": 0.18 },     // fingertip, as fractions of the box, facing right
  "pixelArt": false,                       // true = crisp pixels, no smoothing
  "flipForLeft": true,                     // mirror when walking left
  "animations": {
    // A) list of frames (any image type), played at fps
    "walk": { "frames": ["walk1.png", "walk2.png", "walk3.png"], "fps": 10 },

    // B) per-frame timing: long stare, quick blink
    "idle": { "frames": [ { "file": "idle.png", "ms": 2500 }, { "file": "blink.png", "ms": 120 } ] },

    // C) one image; animated GIF / APNG / WebP animate by themselves
    "happy": { "image": "happy.gif" },

    // D) spritesheet grid (see tools/frames_to_sheet.py)
    "think": { "sheet": { "file": "think.png", "frameWidth": 64, "frameHeight": 64, "count": 8, "columns": 4 }, "fps": 8 },

    // Play once, then switch to another animation
    "wave": { "frames": ["wave1.png", "wave2.png"], "fps": 6, "loop": false, "then": "idle" },

    // Optional extra motion on top: "none" | "breathe" | "bob" | "bounce" | "shake"
    "point": { "image": "point.png", "motion": "bob" }
  }
}
```

### Drawing tips

- **Canvas:** draw every frame on the same square canvas, character standing
  on the bottom edge. Images are scaled to fit `size` and anchored bottom-centre.
- **Formats:** SVG stays sharp at any display scaling and is tiny. PNG/WebP
  at 2x your display size (e.g. 192x192 for a 96 px pet) look crisp on 150%
  screens. Animated GIF is the quickest way to bring in an existing animation.
- **Point pose:** draw him facing **right** reaching up-right. Then set
  `pointer` to where the fingertip is: x = fingertip px / canvas width,
  y = fingertip px / canvas height. The preview shows a pink dot there; adjust
  until it sits on the fingertip.
- **Left-facing art:** with `flipForLeft: true` the art is mirrored when he
  walks left. If your character has asymmetric details (text on a shirt), set
  it to false.
- **Exports:** from Aseprite use File > Export Sprite Sheet (or export frames
  and run `python tools\frames_to_sheet.py frames_folder out.png`). From
  Figma, export each frame as PNG 2x or SVG. From After Effects/Lottie, export
  PNG sequences. (Rive/Lottie playback is on the roadmap.)
- **Recoloring the default:** edit the palette at the top of
  `tools/make_default_pet.py` and run it.

### Performance budget

Frames load once and swap on a timer, so even 30-frame animations are cheap.
Keep individual images under ~500 KB and total pet size under ~20 MB; huge
animated GIFs are the one thing that will cost CPU.

---

## 2. Tutorials

A tutorial is a `.jsonc` file in `customize/tutorials/`. It appears in the
right-click > Tutorials menu as soon as you save it.

```jsonc
{
  "id": "word-bold",
  "title": "Make text bold (Word)",
  "steps": [
    { "say": "Select some text first, then press Next." },                    // just talks
    { "say": "Click Bold.", "find": "Bold", "role": "Button" },              // live lookup
    { "say": "Now drag on the canvas.", "at": { "x": 0.5, "y": 0.5 },       // fixed spot in the window
      "size": { "width": 160, "height": 120 } },
    { "say": "Click Export.", "find": "Export",
      "fallback": { "at": { "x": 0.95, "y": 0.05 } } },                       // live, with a safety net
    { "say": "Point at an exact pixel.", "screen": { "x": 1200, "y": 640 } } // absolute physical px
  ]
}
```

- `find` uses the same matching as the chat. `role` narrows it (`Button`,
  `MenuItem`, `TabItem`, `Edit`, `ListItem`, ...). Run
  `python agent\cli.py --elements` to see exact names and roles.
- `at` is a fraction of the app window, so it survives moving and resizing.
- `agent.tutorialMode` in settings: `live`, `scripted` (always use `at` /
  `screen` when present), or `live-with-fallback` (default).
- Test from a terminal: `python agent\cli.py --tutorial word-bold`.
- `check` (optional) makes Little Guy confirm a step worked before moving on:
  `"check": { "expect": "The Bold button is on", "visible": "Bold" }`.
  `visible` is a control label that appears once the step is done (checked
  with accessibility, fast and free); `expect` describes the finished screen
  (checked with a screenshot when vision is on). If a check fails he says what
  still looks wrong and points again; **Skip check** always moves on. Add
  checks to steps that open menus or change settings, not to steps that only
  explain. AI-planned lessons add them on their own.

**Finding coordinates for scripted steps:** hover the control, press
Ctrl+Shift+P; Little Guy shows the cursor's physical pixel position. Convert
to a window fraction, or use it directly with `screen`.

---

## 3. Look and feel of the UI

Colors, font and radius come from `theme` in settings. The accent (buttons,
highlight, thinking dots, drawings) defaults to Little Guy's outline blue,
`#002BFF`; keep `accentText` readable on it (4.5:1 contrast or more).
**Text size:** right-click > Customize > Text size switches between Small (14
px), Medium (16 px, the default) and Large (18 px); it edits `theme.fontSize`
and the bubble widths in settings.jsonc and keeps your comments.

**Day summaries:** `agent.assistant.summaryItemsPerSource` (default 3) is how
many items each source (Calendar, Messages, Email...) shows before "+N more".
Lines like `Calendar:` show as bold headers in the bubble.

**History:** the chat bubble's History button lists your questions from the
last 7 days (saved in `logs/history.jsonl`, never committed). Right-click >
Testing > Clear chat history deletes it.

For anything beyond
that, edit `desktop/src/renderer/src/styles.css` while `npm run dev` runs; CSS
changes appear instantly. The bubble markup is in
`desktop/src/renderer/src/components/Bubble.tsx`.

### Drawings

The `"draw"` section of settings.jsonc controls how he draws:
`strokeMs` (how long one stroke takes), `beatPauseMs` (pause between beats),
`msPerChar` (narration typing speed), `roughness` (0 = ruler-straight, 3 =
very sketchy), `strokeWidth`, `font` (handwriting font), `colors` (the five
inks), `boardWidth` (largest whiteboard card) and `sketchColor` (your circle
in "circle to ask"). The drawing code is in `desktop/src/renderer/src/draw/`;
`build.ts` decides what each mark looks like.

## 4. Personality

Every list in `personality` is picked from at random, so add as many lines as
you like. `found` lines are put in front of the instruction ("Found it! Click
New."). Messages from the AI are used as-is.

## 5. Matching vocabulary

If people ask for "trash" but the button says "Delete", add to `SYNONYMS` in
`agent/lgagent/matching.py`:

```python
"trash": ("delete", "remove"),
```

Then `cd agent && pytest` to make sure nothing else changed.
