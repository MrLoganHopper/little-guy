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
```

## Requests

| type | payload | result |
|---|---|---|
| `ping` | | `{"action":"none","pong":true}` |
| `ask` / `locate` | `text`, optional `role` | `point_at` |
| `tutorial.list` | | `{"action":"none","tutorials":[...],"problems":{}}` |
| `tutorial.start` | `tutorial` (id) | step: `point_at` or `say`, with `tutorial` info |
| `tutorial.next` / `.back` / `.repeat` | | next step; after the last: `say` with `tutorial.finished` |
| `tutorial.stop` | | `{"action":"none","stopped":true}` |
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
 "tutorial": {"id": "...", "title": "...", "index": 1, "total": 4, "isLast": false}}   // optional

{"id": "r8", "type": "result", "action": "say", "text": "...", "tutorial": {...}}

{"id": "r9", "type": "error", "reason": "not_found", "message": "I looked all over explorer.exe."}

{"id": "r10", "type": "cancelled"}
```

`source` is one of `accessibility`, `ai-pick`, `vision`, `scripted`, `debug`.

Error reasons: `not_found`, `no_window`, `screen_changed`, `off_window`,
`bad_request`, `bad_tutorial`, `no_tutorial`, `unknown_type`, `internal`, plus
Electron-side `timeout`, `agent_exited`, `agent_unavailable`, `agent_starting`.

## Adding a request type

1. Python: add a method in `agent/lgagent/app.py` and register it in `handlers()`.
2. TypeScript: add the name to `AgentRequestType` in `desktop/src/shared/protocol.ts`.
3. Call it from `desktop/src/main/conductor.ts` with `this.agent.request(...)`.
4. Add a test in `agent/tests/test_server.py`.
