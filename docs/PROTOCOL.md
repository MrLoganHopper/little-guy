# Electron ⇄ Python protocol

One JSON object per line over the agent's stdin (requests) and stdout
(events). Python writes logs to stderr only; `print()` is redirected there
automatically. Types live in `desktop/src/shared/protocol.ts`.

## Rules

1. Every request has an `id` and gets **exactly one terminal reply**:
   `result`, `error` or `cancelled`. Zero or more `status` events may come first.
2. Electron enforces a timeout (`agent.timeoutMs`); on timeout it sends
   `cancel` and treats the request as an error, so the UI can never get stuck.
3. Python sends **intent** (where to point, what to say). Electron decides
   **presentation** (walk, fly, poof, which animation).
4. Coordinates from Python are **physical screen pixels**
   (`"units": "physical_px"`). Electron converts them in `main/coords.ts`.

## Notifications (no id, no reply)

```json
{"type": "configure", "settings": { "...agent section of settings.jsonc...": 1, "tutorialsDir": "C:/.../customize/tutorials" }}
{"type": "cancel", "target": "r12"}
{"type": "confirm.reply", "confirmId": "c3", "approved": true, "remember": false}   // remember: "Always allow"
```

## Requests

| type | payload | result |
|---|---|---|
| `ping` | | `{"action":"none","pong":true}` |
| `ask` / `locate` | `text`, optional `role`, optional `focus: {"bounds": {...}}` (circled area, physical px) | `point_at`, `say` or `draw` |
| `tutorial.list` | | `{"action":"none","tutorials":[...],"problems":{}}` |
| `tutorial.start` | `tutorial` (id) | step: `point_at` or `say`, with `tutorial` info |
| `tutorial.next` / `.back` / `.repeat` | | next step; after the last: `say` with `tutorial.finished` |
| `tutorial.stop` | | `{"action":"none","stopped":true}` |
| `tutorial.verify` | | `{"action":"none","verified":bool,"hint":"...","how":"accessibility\|vision\|skipped\|unsure\|timeout","elapsedMs":n,"tutorial":{...}}` |
| `permissions.list` | | `{"action":"none","permissions":[{"connection":"iMessage","action":"send_message","since":"2026-12-01"}]}` |
| `permissions.revoke` | `connection`, `action` | `say` confirming, plus the new `permissions` list |
| `debug.cursor` | | `point_at` the mouse position |
| `debug.elements` | | `{"window":...,"count":n,"elapsedMs":n,"elements":[...]}` |

## Events

```json
{"type": "ready", "version": "0.1.0", "python": "3.12.4", "adapter": "windows-uia", "dpi": "per-monitor-v2", "ai": "off (no API key)"}

{"id": "r7", "type": "status", "state": "searching"}          // searching | thinking | looking

{"id": "r7", "type": "result", "action": "point_at",
 "target": {"units": "physical_px", "bounds": {"x": 430, "y": 140, "width": 70, "height": 32},
            "label": "Sort", "source": "accessibility", "role": "SplitButtonControl", "score": 0.97},
 "instruction": "Click Sort.",
 "note": "guess",                                              // optional: weak match
 "tutorial": {"id": "...", "title": "...", "index": 1, "total": 4, "isLast": false, "hasCheck": true}}   // optional

{"id": "r8", "type": "result", "action": "say", "text": "...", "tutorial": {...}}

{"id": "r11", "type": "result", "action": "draw", "text": "Narration, all beats joined.",
 "drawing": {"mode": "screen", "title": "Your toolbar", "units": "physical_px", "beats": [
   {"say": "This sorts your files.", "marks": [
     {"id": "m1", "kind": "circle", "rect": {"x": 430, "y": 140, "width": 70, "height": 32}, "color": "red"},
     {"id": "m2", "kind": "arrow", "rect": {...}, "from": {...}, "text": "then"}]}]}}

{"id": "r12", "type": "result", "action": "draw",
 "drawing": {"mode": "board", "title": "Git", "layout": "flow-right", "beats": [
   {"say": "You write code.", "nodes": [{"id": "c", "text": "Code", "shape": "note"}], "edges": []},
   {"say": "Commit saves it.", "nodes": [{"id": "m", "text": "Commit"}],
    "edges": [{"from": "c", "to": "m", "label": "git commit"}]}]}}

{"id": "r13", "type": "confirm", "confirmId": "c3", "text": "Can I do this with iMessage? (send_message)\nto: Mom",
 "server": "iMessage", "tool": "send_message",
 "action": "send_message",        // what "Always allow" would cover (null: it can't be remembered)
 "canRemember": true,             // show the Always allow button
 "suggestRemember": false}        // allowed twice already: suggest it

{"id": "r9", "type": "error", "reason": "not_found", "message": "I looked all over explorer.exe."}

{"id": "r10", "type": "cancelled"}
```

`source` is one of `accessibility`, `ai-pick`, `vision`, `scripted`, `debug`.

**Step checks.** A lesson step with `hasCheck` is confirmed before the lesson
moves on: Electron sends `tutorial.verify` after your click (or Next), moves on
when `verified` is true, and otherwise shows `hint` with the step again and
offers Skip check. Anything that can't decide counts as verified.

Drawings: mark `kind` is `circle`, `box`, `underline`, `highlight`, `arrow`,
`label`, `check`, `cross` or `number`; colors are `accent`, `red`, `blue`,
`green`, `yellow`. Board node shapes are `box`, `ellipse`, `diamond`, `note`;
layouts are `flow-right`, `flow-down`, `grid`, `free` (nodes then carry `x`/`y`
as 0..1 fractions). Python resolves screen marks to physical pixels; Electron
converts them (`coords.ts`) and lays out boards (`shared/drawing.ts`). The
types live in `desktop/src/shared/drawing.ts` and `agent/lgagent/drawing.py`.

Error reasons: `not_found`, `no_window`, `screen_changed`, `off_window`,
`bad_request`, `bad_tutorial`, `no_tutorial`, `unknown_type`, `internal`, plus
Electron-side `timeout`, `agent_exited`, `agent_unavailable`, `agent_starting`.

## Adding a request type

1. Python: add a method in `agent/lgagent/app.py` and register it in `handlers()`.
2. TypeScript: add the name to `AgentRequestType` in `desktop/src/shared/protocol.ts`.
3. Call it from `desktop/src/main/conductor.ts` with `this.agent.request(...)`.
4. Add a test in `agent/tests/test_server.py`.
