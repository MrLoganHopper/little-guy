# WAKE WORD: Listen for my name

Added after the push-to-talk build (2026-12-10), at the user's request: start
talking to Little Guy by saying his name instead of holding L, so someone who
hasn't discovered L can still use voice.

Labels follow README.md. IDs here use a `W` prefix so they don't collide with
SPEC.md: `WD-n` decisions, `WA-n` assumptions, `WO-n` open decisions.

## 1. What the user sees

| You say | What happens |
|---|---|
| "Little Guy, where's the export button?" | The voice panel opens while you're still talking (the words you already said are in it), and the question is sent when you pause for about 1 second. |
| "Hey Little Guy." (then a pause) | The panel opens with "Yes?" and waits up to 6 s for the question. Silence or "never mind" closes it quietly. |
| "Yo, how do I undo?" / "Dude, ..." / "Bro, ..." / "Dog, ..." / "Little dude, ..." | Same as the first row. |
| After an answer to a spoken question: "and how do I redo it?" | For 8 s after an answer, any speech counts as a follow-up, so you don't need his name. |
| "Who's that little guy?" / "Can you send me a little guide?" / "A dog is barking." | Nothing. He wakes only when what you say *starts* with a wake word. |
| "Hey, are you coming to dinner?" (to a person) | **He wakes.** Short everyday words can't tell who you're talking to (WA-2). Say "never mind" or press Esc. |

Default words (the user's choice): `little guy`, `little dude`, `dude`, `bro`, `yo`, `hey`, `dog`.
They are configurable in `settings.jsonc` > `voice.wake.words`.

## 2. How it decides

```mermaid
flowchart TD
    MIC["Microphone, 20 ms blocks<br/>(kept 8 s in memory only)"] --> GATE{"Speech after<br/>350 ms of quiet?"}
    GATE -- no --> MIC
    GATE -- "yes: a new stretch" --> WAIT["Wait until the stretch ends<br/>(350 ms quiet) or 2 s pass"]
    WAIT --> READ["Moonshine re-reads the start<br/>(0.3 s before speech .. 2 s in)"]
    READ --> START{"Starts with a wake word?<br/>(after um / okay / so)"}
    START -- no --> MIC
    START -- yes --> WAKE["voice_wake event to Electron"]
    WAKE --> PANEL["Panel opens: Listening... or Yes?"]
    PANEL --> SESSION["voice.listen wake=true:<br/>audio since the start of the stretch, then live"]
    SESSION --> END{"1 s quiet after speech?<br/>(or 6 s with no question)"}
    END -- yes --> SUBMIT["Name dropped from the text,<br/>question sent like a typed one"]
    SUBMIT --> FOLLOW["8 s follow-up window:<br/>any speech wakes him"]
```

**WD-1: Check every speech start, not a keyword spotter.** The first design
(in the research note shown to the user) put a small keyword spotter in front
(sherpa-onnx KWS, 3.3M parameters). It was built and measured: it missed most
one-syllable words ("hey", "yo", "dude", "bro"), and lowering its threshold
did not help (37 → 40 of 52 spotted). The spotter also adds almost nothing,
because a wake word in the middle of a sentence is rejected by the "starts
with" rule anyway. So the shipped design reads the start of every stretch of
speech with the Moonshine model already loaded for push-to-talk. No extra
model or package is needed. [Recommendation, measured]

**WD-2: Wake only when speech starts with a wake word.** This separates
"talking to him" from "talking about him", and it is what lets common words
work at all. Allowed in front: `um`, `uh`, `oh`, `okay`, `so`, `well`,
`alright`, `right`, other wake words ("hey little guy", "yo dude"), and
`a`/`pay`/`hay` only directly before "little" (how "hey little guy" is often
transcribed). Sound-alikes the model produces are accepted for the wake
words only: `jude`/`dood` → dude, `bruh`/`ro` → bro, `hay` → hey, `dawg` →
dog, and `kai`/`bye` for "guy" *only* inside "little guy".

**WD-3: Hand the audio over instead of reopening.** The session gets the
audio from 0.3 s before the stretch began, then live audio from the same open
microphone, so nothing said between "Little Guy" and the panel opening is
lost. The name is removed from the live and final text before it is shown or
sent ("Little Guy, where is it?" becomes "Where is it?").

**WD-4: End on a pause.** There is no key to release, so a session woken by
name ends after `endOfSpeechMs` (1000 ms) of quiet following speech, or
after `waitAfterNameMs` (6000 ms) if only the name was said. Esc cancels
(the key helper watches it without swallowing it). Saying "never mind",
"cancel", "nothing", "not you" or "nope" closes the panel without asking
anything; this also works for push-to-talk.

## 3. Consent, visibility and pauses

**WD-5: Ask once, before the microphone stays on.** With push-to-talk, the
microphone is open only while L is held (SPEC FR-P1, D-8). Listening for a
name needs it open the whole time, so Windows shows the microphone icon in the
taskbar while Little Guy runs. About 5 s after the speech engine is ready, he
asks once: "Want me to listen for my name? ... Your microphone stays on while
I run, and what you say stays on this computer." The answer is stored in
`userData/state.json` (`voice.wakeConsent`). Until it is "yes", the
microphone is never opened for this. Right-click > **Listen for my name**
turns it on or off at any time. Testing > Reset voice onboarding asks again.

**WD-6: Pause automatically** (microphone closed, not just ignored) when:
- another app is using the microphone: a call or a recording. Windows records
  this under `CapabilityAccessManager\ConsentStore\microphone`, checked every 2 s;
- the key helper reports a full-screen app, a presentation, remote desktop or
  a virtual machine;
- the PC is locked or asleep;
- a permission question (Allow / Don't allow) is showing.

**WD-7: Keep audio in memory only.** The last 8 s live in a ring buffer. When
a session ends, everything said to him is dropped from it. Nothing is written
to disk, and the log records only that he woke and with which word, never
what was said. Recognition runs locally (the OpenAI engine is not used for
this). [Constraint, unchanged from SPEC FR-P2]

## 4. Settings (`customize/settings.jsonc` > `voice.wake`)

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Offer it. `false`: never ask, never listen. |
| `words` | the 7 above | Wake words. He wakes only when speech starts with one. |
| `followUpSeconds` | `8` | Follow-up window after an answer to a spoken question. `0` turns it off. |
| `endOfSpeechMs` | `1000` | Quiet that sends the question. |
| `waitAfterNameMs` | `6000` | How long "Yes?" waits for the question. |

Personality lines: `wakeAck` ("Yes?"), `wakeAsk`, `wakeOn`, `wakeOff`.

## 5. Protocol additions (docs/PROTOCOL.md)

| Direction | Message |
|---|---|
| Electron → Python | `{"type": "voice.wake", "on": true, "words": [...]}`: on only with consent and no pause |
| Electron → Python | `{"type": "voice.followup", "seconds": 8}`: an answer to a spoken question just finished |
| Python → Electron | `{"type": "voice_wake", "word": "little guy", "bare": false, "follow": false}` |
| Python → Electron | `{"type": "voice_wake_status", "status": "on: ..." / "paused (Zoom is using the microphone)" / "off (...)"}` |
| Electron → Python | `voice.listen` with `"wake": true, "endpointMs", "waitMs"` |
| Electron → key helper | `{"type": "arm_esc"}` / `{"type": "disarm_esc"}` |
| Key helper → Electron | `{"type": "ctx", "blocked": true, "why": "full-screen window"}` |

Code: `agent/lgagent/voice/wake.py` (decision logic, listener thread,
microphone check), `capture.py` (`MicHub`, `HubCapture`), `session.py`
(end-on-pause), `desktop/src/shared/voice.ts` (`WAKE` input, `handsFree`),
`desktop/src/main/voice.ts` (consent, pauses, follow-up).

## 6. Measured results [Verified, with the stated limits]

All numbers below come from **synthetic speech**: four Piper text-to-speech
voices (two US female, one US male, one UK male) with light background hiss,
run on the cloud workspace's x86 CPU (2 threads). **No real voice, real
microphone or the ARM laptop was involved.** Real numbers will differ; the
on-laptop check is WO-1.

Test stream: 184 utterances, 11.6 minutes, played through the real
`WakeCore` with the real Moonshine-base model.

| Utterances | Count | Woke him |
|---|---|---|
| Calling him, with a question ("Little Guy, where is...", "Yo, where are my downloads?") | 40 | **37** |
| Calling him with a wake word alone ("Hey." "Yo." "Dude.") | 12 | **0** |
| Mentions and sound-alikes ("who's that little guy", "a little guide", "a dog is barking", "my dude is late") | 48 | **0** |
| Ordinary questions without a wake word (tools/voice_phrases.txt) | 60 | **0** |
| Talking to a person with a wake word first ("Hey, are you coming to dinner?", "Dude, that's crazy") | 24 | 22 (by design, WA-2) |

| Cost | Value |
|---|---|
| CPU while people talk constantly | 4.7% of one core (x86), one 180 ms check per stretch of speech, about 16 per minute |
| CPU in silence | Loudness math only |
| Extra models or packages | None |
| Time from the start of speech to the panel opening | About 2.2 s for a long sentence (the check reads up to 2 s); about 0.4 s after the end of a short one |

**Quiet microphones.** The first laptop try (2026-12-10, headphones on) never
woke: the loudness gate (then -55 dBFS) never saw speech start, and earlier
push-to-talk sessions on the same mic counted under 0.5 s of speech in whole
sentences. The gate now uses -62 dBFS plus 9 dB above the room's own noise
level, and quiet clips are turned up (up to 20x) before the check. The same
synthetic test with all audio 25 dB quieter: 37 of 52 called woke him, 0 of
108 mentions and ordinary questions. While listening, the log reports the
mic's background and loudest levels every minute (never words), so a mic
that is too quiet shows up there.

End to end through `VoiceService` (fake microphone playing in real time, real
models): "Little Guy, where is the search box?" was sent as "Where is the
search box?"; "Hey Little Guy." then a separate "where is the sort button"
was sent as "Where is the sort button?"; "Yo, where are my downloads?" was
sent as "Where are my downloads?".

## 7. Assumptions and open decisions

- **WA-1** Real voices say lone words ("Hey.") more clearly than these
  low-quality synthetic voices, which turned isolated "hey" into "paid" or
  nothing. Unverified: until WO-1 runs, treat a lone one-syllable word as
  unreliable and "Little Guy" or "word + question" as the reliable forms.
- **WA-2** Everyday words (`hey`, `yo`, `dude`, `bro`, `dog`) will wake him
  when said to people in the room. This follows from the user's word choice,
  not from the models: nothing in the audio says who "hey" is for. Each false
  wake costs one AI request if not cancelled.
- **WO-1** First try on the laptop found the quiet-mic problem above and a
  self-pause (his own window counted as full screen); both fixed. Still to
  measure on the laptop with real voices: wake rate per word, false
  wakes per hour in a normal room and with a TV on, CPU on ARM.
- **WO-2** If false wakes from everyday words are too frequent, the options
  are: drop those words; or let the AI decline questions clearly meant for
  someone else, without answering. The second costs a request per false wake.
- **WO-3** Microphone-in-use detection relies on a Windows registry location
  that is not a documented API. If it stops working, listening simply does
  not pause during calls (two apps can share the mic, so calls still work).
- **WO-4** HCI: does asking for an always-on microphone at first run scare
  people off push-to-talk too? Usability round 3 (TEST_PLAN.md §5) should
  note how people answer the question and why.
