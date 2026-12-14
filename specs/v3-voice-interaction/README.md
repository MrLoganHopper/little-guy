# Little Guy V3: Voice Interaction Specification

Push-to-talk voice input for Little Guy: hold **L**, speak, release, and the spoken instruction goes through the same pipeline as a typed question. Since 2026-12-10 you can also say his name instead ("Little Guy, where is..."): see [WAKE_WORD.md](WAKE_WORD.md).

This folder started as the hand-off spec. **The feature has since been built from it** (2026-12-09/10); see the build notes below. No usability results exist yet for the voice feature.

## Reading order

| File | What it answers |
|---|---|
| [SPEC.md](SPEC.md) | What the feature does, exactly, from the user's side. Requirements, parameters, copy, settings. |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Where each piece lives in the existing code, new modules, protocols, data flow. |
| [STATE_MACHINE.md](STATE_MACHINE.md) | Every state, transition, timeout, error path and cancellation. |
| [RESEARCH.md](RESEARCH.md) | Alternatives compared, sources, and why each recommendation won. |
| [HCI_RATIONALE.md](HCI_RATIONALE.md) | Traceability from user research and ACAD 325 concepts to design decisions, with trade-offs. |
| [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) | Ordered tasks, affected files, dependencies, acceptance criteria. |
| [TEST_PLAN.md](TEST_PLAN.md) | Unit, integration, manual and usability evaluation procedures. |
| [WAKE_WORD.md](WAKE_WORD.md) | Listen for my name: added after the build. Design, consent, settings, measured results (synthetic speech). |

## Build status

| Item | Status |
|---|---|
| Code | Implemented per IMPLEMENTATION_PLAN.md; departures listed in its section 7 |
| Automated tests | Passing: see [TEST_RESULTS.md](TEST_RESULTS.md) |
| Windows-only checks (keyboard hook, microphone, real Electron window) | **Not run yet**: spikes S-1/S-2 ([SPIKE_RESULTS.md](SPIKE_RESULTS.md)) and TEST_PLAN.md sections 3 and 4 need the laptop |
| Usability round 3 | Not run (TEST_PLAN.md section 5) |

## Labels used in every document

Every claim that matters for implementation carries one of these labels.

| Label | Meaning |
|---|---|
| **[F-n] Verified** | Checked in the current codebase on 2026-12-09/10 (commit `7b55a49`). File paths are relative to the repo root. |
| **[R-n] Researched** | Taken from current official documentation or vendor pages. Sources are listed in RESEARCH.md. |
| **[D-n] Decision** | A design decision made in this spec. The implementing agent should follow it without re-deciding. |
| **[A-n] Assumption** | Believed true but not checked. If it turns out false, revisit the linked decisions. |
| **[O-n] Open** | An unresolved design decision for the team. Each has a recommended default so work is never blocked. |

The full registers of F, D, A and O items live in SPEC.md (sections 9 to 12). The R items live in RESEARCH.md.

## The design in one paragraph

A small Python helper process (`agent/keyhook.py`) installs a Windows low-level keyboard hook. It tells a bare L **tap** apart from an L **hold**. Taps are given back to the user's app; holds start a voice session [D-3]. Electron main runs a `VoiceController` state machine [D-6]. It asks the existing Python agent to open the microphone and run a **local** speech recognizer [D-1, D-2]. The agent streams level and partial-transcript events back. The existing full-screen overlay morphs Little Guy into a centered, hand-drawn panel with a live waveform and live text [D-4]. On release, the transcript is finalized, the panel collapses into Little Guy, and the text is handed to the existing `Conductor.ask()`. From that point everything is identical to a typed question [D-7].
