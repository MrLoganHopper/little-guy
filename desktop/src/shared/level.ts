// Turns microphone loudness (dBFS readings from the agent, ~31 per second)
// into a smooth 0..1 envelope for the waveform. Pure and unit tested.
//
// - An adaptive noise floor (10th percentile of the last ~2 s, clamped to
//   -70..-40 dBFS) keeps a quiet room nearly flat and a noisy room calm.
// - Speech near -12 dBFS fills the meter; a 0.6 power curve lifts soft voices.
// - Attack 25 ms / release 200 ms: rises with the voice, falls back gently.

export interface EnvelopeOptions {
  attackMs: number
  releaseMs: number
  ceilingDb: number
  floorStartDb: number
  floorMinDb: number
  floorMaxDb: number
  historySize: number
  curve: number
}

export const ENVELOPE_DEFAULTS: EnvelopeOptions = {
  attackMs: 25,
  releaseMs: 200,
  ceilingDb: -12,
  floorStartDb: -55,
  floorMinDb: -70,
  floorMaxDb: -40,
  historySize: 62,
  curve: 0.6
}

export class Envelope {
  value = 0
  target = 0
  floor: number
  private history: number[] = []
  private o: EnvelopeOptions

  constructor(options: Partial<EnvelopeOptions> = {}) {
    this.o = { ...ENVELOPE_DEFAULTS, ...options }
    this.floor = this.o.floorStartDb
  }

  /** A new loudness reading (dBFS) from the microphone. */
  push(db: number): void {
    const o = this.o
    this.history.push(db)
    if (this.history.length > o.historySize) this.history.shift()
    if (this.history.length >= 8) {
      const sorted = [...this.history].sort((a, b) => a - b)
      this.floor = Math.min(o.floorMaxDb, Math.max(o.floorMinDb, sorted[Math.floor(sorted.length / 10)]))
    }
    this.target = normalize(db, this.floor, o.ceilingDb, o.curve)
  }

  /** Advance the smoothing by dt milliseconds; returns the current 0..1 level. */
  step(dtMs: number): number {
    const tau = this.target > this.value ? this.o.attackMs : this.o.releaseMs
    const a = 1 - Math.exp(-Math.max(0, dtMs) / tau)
    this.value += (this.target - this.value) * a
    return this.value
  }

  /** Mic closed: let the level fall to zero. */
  silence(): void {
    this.target = 0
  }
}

export function normalize(db: number, floorDb: number, ceilingDb: number, curve = 0.6): number {
  if (!Number.isFinite(db)) return 0
  const span = Math.max(1, ceilingDb - floorDb)
  const x = Math.min(1, Math.max(0, (db - floorDb) / span))
  return Math.pow(x, curve)
}
