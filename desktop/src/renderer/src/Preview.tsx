// Pet preview window (right-click Little Guy > Customize > Preview pet animations).
// Plays every animation side by side and live-reloads when you save files,
// so you can iterate on art without triggering each state by hand.

import { useEffect, useRef, useState } from 'react'
import type { OverlayConfig } from '@shared/ipc'
import { PET_STATES, resolveAnimation, type NormalizedPet } from '@shared/pet'
import { SpriteAnimator } from './pet/SpriteAnimator'

function Cell({ pet, state, revision, flip }: { pet: NormalizedPet; state: string; revision: number; flip: boolean }) {
  const sprite = useRef<HTMLDivElement>(null)
  const motion = useRef<HTMLDivElement>(null)
  const resolved = resolveAnimation(pet, state)
  useEffect(() => {
    if (!sprite.current || !motion.current) return
    const a = new SpriteAnimator(sprite.current, motion.current)
    // Non-looping animations replay every couple of seconds in the preview.
    a.onEnd = () => window.setTimeout(() => a.play(state, true), 900)
    void a.setPet(pet).then(() => a.play(state, true))
    return () => a.destroy()
  }, [pet, state, revision])

  const showPointer = state === 'point'
  return (
    <figure className="cell">
      <div className="cell-stage">
        <div style={{ position: 'relative', transform: flip ? 'scaleX(-1)' : undefined }}>
          <div ref={motion} className="pet-motion">
            <div ref={sprite} className="pet-sprite" />
          </div>
          {showPointer && (
            <span
              className="pointer-dot"
              title="pet.json pointer: where the fingertip lands on the target"
              style={{ left: pet.pointer.x * pet.width, top: pet.pointer.y * pet.height }}
            />
          )}
        </div>
      </div>
      <figcaption>
        <b>{state}</b>
        {resolved !== state && <span className="fallback"> uses {resolved}</span>}
      </figcaption>
    </figure>
  )
}

export function Preview() {
  const [cfg, setCfg] = useState<OverlayConfig | null>(null)
  const [flip, setFlip] = useState(false)
  useEffect(() => {
    window.littleGuy.onConfig(setCfg)
    window.littleGuy.ready()
  }, [])

  if (!cfg) return <div className="preview">Loading...</div>
  const pet = cfg.pet
  const extra = pet ? Object.keys(pet.animations).filter((k) => !(PET_STATES as readonly string[]).includes(k)) : []

  return (
    <div className="preview">
      <header>
        <h1>{pet?.name ?? 'No pet loaded'}</h1>
        <p>
          Edit files in <code>customize/pets/{cfg.settings.pet.name}/</code> and save. This window updates by itself.
        </p>
        <label>
          <input type="checkbox" checked={flip} onChange={(e) => setFlip(e.target.checked)} /> Facing left
        </label>
      </header>
      {(cfg.petError || cfg.settingsError) && <div className="problem">{cfg.petError || cfg.settingsError}</div>}
      {pet?.warnings.map((w) => (
        <div key={w} className="warning">
          {w}
        </div>
      ))}
      {pet && (
        <div className="grid">
          {[...PET_STATES, ...extra].map((state) => (
            <Cell key={state} pet={pet} state={state} revision={cfg.revision} flip={flip && pet.flipForLeft} />
          ))}
        </div>
      )}
    </div>
  )
}
