# HCI RATIONALE: Why the voice interaction is designed this way

Course: USC ACAD 325, Human Technology Interaction and the User Experience (approved extra-credit refinement).
Slide references are taken from the assignment brief. The slides themselves were not available while writing this document [A-9].

**What this document does and does not claim.** It traces design decisions to an observed usability problem and to course concepts. It does **not** claim that the voice feature improves usability. Nothing has been built or tested with users yet. The evaluation that would support or refute these hypotheses is in TEST_PLAN.md §5.

---

## 1. The observed problem

| Item | Detail |
|---|---|
| Evidence | In usability testing round 2, all three participants tried to speak directly to Little Guy, although the prototype accepted only typed instructions [A-5]. |
| Interpretation | Little Guy's character design (a face, hand-drawn body, speech bubble, a pet that "talks") communicates that he can be talked to. Users acted on that perceived affordance. |
| Gap | The system had no voice input, and nothing told users that. The mismatch between what the design suggested and what the system supported produced failed attempts. |
| Response | Either remove the suggestion (make him less person-like) or support it. Removing it would lose the emotional design that motivates the product, so V3 supports it, with an explicit signifier for how. |
| Sample size caveat | Three participants is enough to reveal a usability problem, but not to estimate how common it is. The round 3 plan measures the new design directly instead of assuming the fix works. |

---

## 2. Traceability overview

```mermaid
flowchart LR
  E1["Round 2 evidence:<br/>3/3 participants spoke<br/>to Little Guy"]
  C1["Affordances and signifiers<br/>W1D2 s31-35"]
  C2["Visibility and discoverability<br/>W1D2 s8, s40"]
  C3["Feedback<br/>W1D2 s39"]
  C4["Emotional design<br/>W1D2 s14-25"]
  C5["Mixed initiative and user control<br/>W4D2 s17-29"]
  C6["Ethics and privacy<br/>W12D1 s7"]
  C7["Iterative prototyping<br/>W4D2 s13-14"]

  D3["Hold L to talk<br/>(D-3, D-12)"]
  D11["L-key + mic hint animation<br/>(D-11, FR-O1..O4)"]
  DW["Live waveform + live text<br/>(FR-L3..L5)"]
  DM["Pet morphs into panel and back<br/>(D-4, §5.4)"]
  DC["Esc cancel, Edit after submit<br/>(D-13)"]
  DP["Mic only while held, local model,<br/>no audio stored (D-1, D-8, D-9)"]
  DF["No focus stealing<br/>(D-5)"]
  DT["Typed input kept<br/>(FR-T1)"]

  E1 --> C1 --> D3
  E1 --> C7
  C1 --> D11
  C2 --> D11
  C3 --> DW
  C4 --> DM
  C4 --> D11
  C5 --> D3
  C5 --> DC
  C5 --> DF
  C5 --> DT
  C6 --> DP
  C7 --> E1
```

### Traceability matrix

| Concept | Design decision | Requirement(s) | How it will be evaluated (TEST_PLAN.md) |
|---|---|---|---|
| Affordances and signifiers | Support the affordance users already perceive (speech) and add a signifier for **how** (the L-key + mic hint) | D-3, D-11, FR-A1, FR-O1, FR-O3 | U-1: unprompted discovery; post-task question "How did you know you could talk to him?" |
| Visibility and discoverability | Recurring hint while idle; chat-box tip; hint retires after first use | FR-O1 to FR-O4, FR-S7 | U-1 time to first voice use; count of hints seen before first use (from state.json) |
| Feedback | Panel appears at activation; waveform tracks real loudness; live words; "Got it..."; existing think animation | FR-L1 to FR-L5, FR-S2, FR-S5 | U-2 think-aloud remarks about whether he heard them; SEQ rating; M-7 onset clipping |
| Emotional design | He turns into the panel and back, in his own hand-drawn style and voice; playful hint; playful error lines | D-4, D-11, SPEC §5, §6 | U-4 adjective pick list and interview question on how talking to him felt |
| Mixed initiative and user control | User decides when recording starts and stops; Esc cancels; Edit and Cancel after release; typing kept; focus never taken | D-5, D-13, FR-A8, FR-C1 to FR-C4, FR-T1 | U-3 correction task; count of unintended activations in U-5 |
| Ethics and privacy | Mic opens only during an intentional hold; panel visible whenever it is open; local recognition; audio never stored; key helper never logs keys | D-1, D-8, D-9, FR-P1 to FR-P7 | M-6 privacy checks; U-4 interview question on comfort with the mic |
| Iterative prototyping | V3 targets a specific observed breakdown and adds measures to check it in round 3 | §1, TEST_PLAN §5 | Round 3 compares discovery and success against the round 2 observation |

---

## 3. Concept by concept

### 3.1 Affordances and signifiers (Week 1, Day 2, slides 31-35)

- **Perceived affordance.** A character with a face and a speech bubble suggests conversation. Round 2 showed users acting on that suggestion [A-5]. V3 makes the affordance real instead of fighting it.
- **The signifier problem.** Speaking needs a trigger, and nothing about Little Guy says "hold L". The hint animation is a **signifier**: he literally becomes the key to press and the microphone it activates. Since it shows the exact physical action (an L keycap being pressed and held), it maps directly to what the user's hand must do.
- **Why L.** The brief chose L (for "Little Guy" and "listen"). Research found standalone letters are unusual for push-to-talk because of typing conflicts [R-B7]. V3 keeps L, as the brief intends, and contains the conflict with the tap/hold filter, the typing-burst gate and the text-field rule [D-12, D-21]. A configurable alternative key exists for contexts where L cannot work [D-19].
- **Secondary signifier.** The chat footer "Tip: hold L to talk instead" appears where a user who wants to communicate is already looking [FR-O4].

### 3.2 Visibility and discoverability (Week 1, Day 2, slides 8 and 40)

- Voice input is invisible by nature: there is no button for it on screen. The hint makes the capability visible at moments when the user is not busy (Little Guy idle, no bubble, no lesson) [FR-O1].
- **Retiring the hint** after first successful use avoids training users to ignore Little Guy's animations. Discovery is defined as a submitted voice question, so a user who only triggered accidental activations keeps seeing the hint [STATE_MACHINE §6].
- The first-ever hint adds a short caption. The animation alone may be ambiguous to some users (is he a key, a speaker, a toy?). The caption removes that ambiguity once without becoming nagging text [O-10].
- **Not advertising what cannot work.** The hint stops if the key helper or microphone is unavailable [FR-O6]. A signifier for an unavailable action would be a false affordance.

### 3.3 Feedback (Week 1, Day 2, slide 39)

The design provides feedback at every stage, matched to the question the user has at that moment:

| User's question | Feedback | Latency target |
|---|---|---|
| Did it notice me holding L? | Little Guy morphs into the panel | Starts at the 300 ms threshold |
| Is it hearing me right now? | Waveform moves with my voice; flat dashed line until the mic is live | Mic live within about 300 ms (measured in M-7); levels at about 31 Hz |
| What does it think I said? | Words appear as I speak; tentative words in lighter blue | Partials every 500 ms or faster when the engine streams |
| Did it get the end? | "Got it..." heading, then the final text | 200 ms tail, then finalization |
| What is it doing now? | Panel shrinks into him; existing think animation; "You asked: ..." | Same as typed questions |

- The waveform is driven by **real** levels, not a decorative loop [FR-L3], so it is honest feedback. Silence shows only a small ripple, which tells the user it is waiting for them.
- Distinguishing settled from tentative text (FR-L5) shows that recognition is in progress, so a mid-word error is not mistaken for the final result.
- Error feedback names the cause and the next step in one sentence (SPEC §6), for example pointing to the Windows setting when the mic is blocked [FR-E2].

### 3.4 Emotional design (Week 1, Day 2, slides 14-25)

- **Visceral:** the panel uses Little Guy's own materials: hand-drawn blue outlines (roughjs, as in his drawings), paper-colored card, his drawing font for the heading [SPEC §5]. The waveform bars have fixed hand-drawn jitter. Nothing looks like a generic system dialog.
- **Behavioral:** the interaction is fast and predictable. Hold, talk, release. No dialog boxes, no focus changes, the same thinking and answering behavior as typing.
- **Reflective:** he does not disappear and get replaced by a tool. He **becomes** the listening panel and comes back, which keeps the character as the one listening. The playful hint and his curt, cheeky copy ("Okay, never mind.", "My ears glitched.") keep his personality during errors. Errors are framed as his limitation, not the user's mistake.
- **Accessibility constraint on delight:** animations respect Windows' reduced-motion setting with a short crossfade [R-C5]. Delight should not cost comfort.

### 3.5 Mixed-initiative interaction and user control (Week 4, Day 2, slides 17-29)

- **The user initiates and terminates.** Recording starts only on an intentional hold and ends on release (push-to-talk), not by automatic voice activity detection. The system never decides on its own that the user has finished speaking, except at the 30 s safety cap, which is announced 5 s in advance [FR-L6].
- **Cancel at every stage:** Esc while holding, Ctrl+Shift+X at any time, Cancel while thinking [FR-C1, FR-C2].
- **Correction without derailing the default path.** The default is immediate submission, because a confirm step would add a click and a focus change to every question. Correction is offered at the moment it is useful: the transcript is visible while speaking (press Esc if wrong) and in "You asked" while thinking, with **Edit** to fix and resend [FR-C4, O-5].
- **The system takes initiative only in low-cost ways.** The hint is the only proactive behavior, and it is rate-limited and retires itself [FR-O1].
- **No focus stealing** [D-5]. The user's app keeps the keyboard, so their task is not disrupted.
- **Typing stays first-class** [FR-T1]. Voice is an additional path, never a replacement. Users in a shared office, users with speech differences, and anyone in a quiet place can keep typing.

### 3.6 Ethics and privacy (Week 12, Day 1, slide 7)

| Principle | Design |
|---|---|
| Record only on intent | Mic opens after the hold threshold and closes 200 ms after release; no pre-roll, no keep-open [D-8]. **Exception, opt-in:** "listen for my name" (WAKE_WORD.md) keeps the mic open, and is only turned on after Little Guy asks and the user says yes [WD-5] |
| Make recording visible | The panel is on screen for the entire time the mic is open; it has no hidden state [FR-P4]. Windows also shows its own mic-in-use indicator |
| Minimize collection | Audio is processed in memory and never saved [D-9]. Recognition is local by default, so audio never leaves the computer [D-1] |
| Minimize retention | Transcripts follow the same path as typed questions (`logs/history.jsonl`, local, 7-day view, clearable). This trade-off is open [O-7] |
| No hidden surveillance | The key helper reports only push-to-talk events and logs no key codes [FR-P6]. Its code is short and readable so anyone can audit it |
| Honest about third parties | If a cloud engine is enabled, the panel says "Listening (cloud)" [FR-P7] |

### 3.7 Iterative prototyping (Week 4, Day 2, slides 13-14)

V3 is one iteration aimed at one observed breakdown. It keeps everything that already works (pointing, lessons, drawings, typed chat) and changes only the input channel. Round 3 is planned to check whether the breakdown is fixed (TEST_PLAN.md §5), with explicit criteria for what would count as success or failure. If round 3 shows the hint is missed or L interferes with typing, the alternative key and hint parameters are already settings, so the next iteration can tune them without architectural changes.

---

## 4. Trade-offs between principles

| Tension | Option chosen | What it costs | Mitigation |
|---|---|---|---|
| **Privacy vs feedback latency.** Opening the mic at key-down would capture the first syllable | Mic opens at activation [D-8] | Words spoken before the waveform appears may be lost [A-4] | The waveform appearing is the cue to speak; M-7 measures clipping; O-3 keeps the alternative open |
| **Discoverability vs annoyance.** More frequent hints are found sooner but irritate | Backoff schedule, per-session cap, retire after first use | Some users may need more exposures | U-1 records hints seen before discovery; schedule is configurable |
| **Natural trigger (bare L) vs not interfering with typing** | Bare L with tap/hold filter, burst gate, text-field rule | Taps of L arrive about one key press late outside fast typing; holding L in some apps starts voice instead of the app's action | `passThroughApps`, `holdMsInTextFields: 0`, alternative key [O-4, O-9] |
| **User control vs speed.** A "Send this?" review would give more control | Immediate submit with Edit/Cancel during thinking [O-5] | A misheard question may run briefly before the user cancels it | Visible transcript before and after release; cancel is one keypress or click |
| **Feedback vs focus preservation.** Buttons in the panel (cancel, retry) would be helpful | No interactive elements in the panel [D-5] | Cancel is a key (Esc) rather than a visible button | Esc is the conventional cancel key; error bubbles after the panel do have buttons |
| **Privacy (local) vs accuracy (cloud)** | Local engine by default [D-1] | App names may be recognized less accurately than a cloud model with keyword prompting (unmeasured) | Vocabulary hints where supported; the downstream AI tolerates small errors; Edit; opt-in cloud [O-8] |
| **Playfulness vs accessibility** | Morph and hint animations, reduced-motion fallback | Reduced-motion users see a simpler transition | Same information conveyed by text headings |
| **Discoverability vs an always-on mic.** A wake word reaches people who never find L, but it needs the microphone open all the time | Opt-in: asked once at first run, with the trade-off stated; easy to turn off from the menu [WD-5] | People who say no rely on the L hint; asking may make some people wary of voice altogether [WO-4] | Pauses during calls, full screen and the lock screen; audio in memory only; Windows' own mic indicator stays visible [WD-6, WD-7] |
| **Familiar words vs false wakes.** "Hey", "yo", "dude" are what people naturally say, but they also say them to each other | The user chose to include them; he wakes only when speech *starts* with one [WD-2] | Talking to a person with "Hey, ..." wakes him (22 of 24 in the synthetic test) | "Never mind" or Esc closes the panel; the word list is a setting [WO-2] |
| **Honesty vs simplicity.** The README must admit that bare L does not work in Administrator windows | Documented limitation [FR-A11] | Slightly more complex mental model | Typing still works there; the alternative trigger is not affected by the user's own focus |

---

## 5. Accessibility notes

- Voice input can help users who find typing slow or painful. It must never be the only way, so typed input stays [FR-T1].
- Users with speech differences may get poor recognition. Edit and typing are always one step away.
- Users who rely on Sticky Keys or Filter Keys get normal L behavior, since those settings change key timing [FR-A7].
- The panel's text is at least 20 px with high contrast settled text. Tentative text at 55% opacity is supplementary, and the final text is always full contrast.
- Screen readers: a hidden polite live region announces "Listening" and the final transcript only, not every partial [R-C4]. Whether Narrator reads it from a never-focused window is unverified and is tested in M-9.

---

## 6. Claims register

| Claim in this document | Status |
|---|---|
| Round 2 participants tried to speak to Little Guy | From the brief [A-5]; not independently verified |
| Voice input will reduce failed first attempts | **Hypothesis**, to be tested in round 3 (U-1, U-2) |
| The hint will be noticed and understood | **Hypothesis**, U-1 |
| L will not interfere with typing | **Hypothesis**, K-1 to K-20 and U-5 |
| Local recognition is accurate enough for app instructions | **Hypothesis**, spike S-1 and U-2 |
| Audio never leaves the computer with the default engine | **Design property**, verified by M-6 network check once built |
