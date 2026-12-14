// Pet manifest (customize/pets/<name>/pet.json) and its normalized form.
// See docs/CUSTOMIZING.md for a friendly walkthrough.

export const PET_STATES = [
  'idle', 'walk', 'fly', 'point', 'think', 'talk', 'happy',
  'confused', 'drag', 'fall', 'sleep', 'wave', 'hint'
] as const
export type PetState = (typeof PET_STATES)[number]

/** If an animation is missing, Little Guy plays the next one in its chain. */
export const DEFAULT_FALLBACKS: Record<string, string> = {
  fly: 'walk',
  fall: 'drag',
  drag: 'idle',
  wave: 'happy',
  happy: 'idle',
  think: 'idle',
  talk: 'idle',
  confused: 'idle',
  sleep: 'idle',
  point: 'idle',
  walk: 'idle',
  /** Voice onboarding: Little Guy turns into an L key and a microphone. */
  hint: 'wave'
}

export type Motion = 'none' | 'bob' | 'bounce' | 'shake' | 'breathe'

export interface FrameSpec {
  file: string
  ms?: number
}

export interface AnimationSpec {
  /** A list of image files played in order. */
  frames?: Array<string | FrameSpec>
  /** A single image. Animated GIF / APNG / WebP play by themselves. */
  image?: string
  /** A grid spritesheet. */
  sheet?: {
    file: string
    frameWidth: number
    frameHeight: number
    count: number
    columns?: number
    start?: number
  }
  fps?: number
  loop?: boolean
  /** Animation to switch to when a non-looping one ends. */
  then?: string
  /** Extra procedural motion layered on top (cheap CSS animation). */
  motion?: Motion
}

export interface PetManifest {
  name?: string
  size?: { width: number; height: number }
  /** Fingertip position when pointing, as fractions of the pet box (facing right). */
  pointer?: { x: number; y: number }
  pixelArt?: boolean
  /** Mirror the art when moving left. Turn off if you draw separate left-facing frames. */
  flipForLeft?: boolean
  animations: Record<string, AnimationSpec>
  fallbacks?: Record<string, string>
}

export type NormalizedAnimation =
  | { kind: 'frames'; frames: { url: string; ms: number }[]; loop: boolean; then?: string; motion: Motion }
  | { kind: 'image'; url: string; loop: boolean; then?: string; motion: Motion; ms: number }
  | {
      kind: 'sheet'
      url: string
      frameWidth: number
      frameHeight: number
      count: number
      columns?: number
      start: number
      ms: number
      loop: boolean
      then?: string
      motion: Motion
    }

export interface NormalizedPet {
  id: string
  name: string
  width: number
  height: number
  pointer: { x: number; y: number }
  pixelArt: boolean
  flipForLeft: boolean
  animations: Record<string, NormalizedAnimation>
  fallbacks: Record<string, string>
  warnings: string[]
}

const DEFAULT_MOTION: Record<string, Motion> = { idle: 'breathe', sleep: 'breathe', happy: 'bounce', confused: 'shake' }

export function normalizePet(
  id: string,
  manifest: PetManifest,
  urlFor: (file: string) => string,
  scale = 1
): NormalizedPet {
  const warnings: string[] = []
  if (!manifest || typeof manifest !== 'object' || !manifest.animations) {
    throw new Error('pet.json needs an "animations" object')
  }
  const size = manifest.size ?? { width: 96, height: 96 }
  const animations: Record<string, NormalizedAnimation> = {}

  for (const [name, spec] of Object.entries(manifest.animations)) {
    const fps = spec.fps && spec.fps > 0 ? spec.fps : 6
    const frameMs = Math.round(1000 / fps)
    const loop = spec.loop ?? true
    const motion = spec.motion ?? DEFAULT_MOTION[name] ?? 'none'
    if (spec.frames && spec.frames.length > 0) {
      animations[name] = {
        kind: 'frames',
        frames: spec.frames.map((f) =>
          typeof f === 'string' ? { url: urlFor(f), ms: frameMs } : { url: urlFor(f.file), ms: f.ms ?? frameMs }
        ),
        loop,
        then: spec.then,
        motion
      }
    } else if (spec.sheet) {
      const s = spec.sheet
      if (!s.file || !s.frameWidth || !s.frameHeight || !s.count) {
        warnings.push(`"${name}": a sheet needs file, frameWidth, frameHeight and count`)
        continue
      }
      animations[name] = {
        kind: 'sheet',
        url: urlFor(s.file),
        frameWidth: s.frameWidth,
        frameHeight: s.frameHeight,
        count: s.count,
        columns: s.columns,
        start: s.start ?? 0,
        ms: frameMs,
        loop,
        then: spec.then,
        motion
      }
    } else if (spec.image) {
      animations[name] = { kind: 'image', url: urlFor(spec.image), loop, then: spec.then, motion, ms: frameMs }
    } else {
      warnings.push(`"${name}" has no frames, image or sheet, so it was skipped`)
    }
  }

  if (!animations.idle) {
    throw new Error('pet.json must define an "idle" animation')
  }
  for (const name of Object.keys(manifest.animations)) {
    if (!(PET_STATES as readonly string[]).includes(name) && !manifest.fallbacks?.[name]) {
      warnings.push(`"${name}" isn't a built-in state; it will only play if you trigger it yourself`)
    }
  }

  return {
    id,
    name: manifest.name ?? id,
    width: Math.round(size.width * scale),
    height: Math.round(size.height * scale),
    pointer: manifest.pointer ?? { x: 0.9, y: 0.2 },
    pixelArt: manifest.pixelArt ?? false,
    flipForLeft: manifest.flipForLeft ?? true,
    animations,
    fallbacks: { ...DEFAULT_FALLBACKS, ...(manifest.fallbacks ?? {}) },
    warnings
  }
}

/** Follow the fallback chain until we find an animation the pet actually has. */
export function resolveAnimation(pet: Pick<NormalizedPet, 'animations' | 'fallbacks'>, state: string): string {
  let current = state
  const seen = new Set<string>()
  while (!pet.animations[current]) {
    if (seen.has(current)) return 'idle'
    seen.add(current)
    current = pet.fallbacks[current] ?? 'idle'
  }
  return current
}
