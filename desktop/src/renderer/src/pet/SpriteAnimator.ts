// Plays one pet animation at a time on a single <div>.
//
// Performance notes:
//  * Frames are swapped with setTimeout at the animation's own fps, not every
//    display frame, so an idle pet costs almost nothing.
//  * Every image is preloaded and decoded up front, so swaps never stutter.
//  * Procedural motion (breathe/bob/bounce/shake) is a CSS animation, which
//    runs on the compositor without any JavaScript.

import { resolveAnimation, type NormalizedAnimation, type NormalizedPet } from '@shared/pet'

const sheetSizes = new Map<string, { w: number; h: number }>()

function preload(url: string): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const size = { w: img.naturalWidth, h: img.naturalHeight }
      sheetSizes.set(url, size)
      img.decode?.().catch(() => undefined)
      resolve(size)
    }
    img.onerror = () => {
      console.warn('[pet] could not load', url)
      resolve(null)
    }
    img.src = url
  })
}

export class SpriteAnimator {
  private pet!: NormalizedPet
  private current = ''
  private frame = 0
  private timer: number | null = null
  /** Called when a non-looping animation finishes. */
  onEnd: ((name: string) => void) | null = null

  constructor(
    private el: HTMLElement,
    private motionEl: HTMLElement
  ) {}

  get playing(): string {
    return this.current
  }

  async setPet(pet: NormalizedPet): Promise<void> {
    this.pet = pet
    this.el.style.width = `${pet.width}px`
    this.el.style.height = `${pet.height}px`
    this.el.style.imageRendering = pet.pixelArt ? 'pixelated' : 'auto'
    const urls = new Set<string>()
    for (const a of Object.values(pet.animations)) {
      if (a.kind === 'frames') a.frames.forEach((f) => urls.add(f.url))
      else urls.add(a.url)
    }
    await Promise.all([...urls].map(preload))
    const again = this.current || 'idle'
    this.current = ''
    this.play(again)
  }

  play(state: string, restart = false): void {
    if (!this.pet) return
    const name = resolveAnimation(this.pet, state)
    if (name === this.current && !restart) return
    this.current = name
    this.frame = 0
    this.clear()
    this.motionEl.dataset.motion = this.anim.motion
    this.render()
    this.schedule()
  }

  private get anim(): NormalizedAnimation {
    return this.pet.animations[this.current]
  }

  private render(): void {
    const a = this.anim
    const s = this.el.style
    if (a.kind === 'frames' || a.kind === 'image') {
      const url = a.kind === 'frames' ? a.frames[this.frame].url : a.url
      s.backgroundImage = `url("${url}")`
      s.backgroundSize = 'contain'
      s.backgroundPosition = 'center bottom'
      return
    }
    const size = sheetSizes.get(a.url)
    if (!size) return
    const cols = a.columns ?? Math.max(1, Math.floor(size.w / a.frameWidth))
    const idx = a.start + this.frame
    const sx = this.pet.width / a.frameWidth
    const sy = this.pet.height / a.frameHeight
    s.backgroundImage = `url("${a.url}")`
    s.backgroundSize = `${size.w * sx}px ${size.h * sy}px`
    s.backgroundPosition = `${-(idx % cols) * a.frameWidth * sx}px ${-Math.floor(idx / cols) * a.frameHeight * sy}px`
  }

  private schedule(): void {
    const a = this.anim
    const count = a.kind === 'frames' ? a.frames.length : a.kind === 'sheet' ? a.count : 1
    const ms = a.kind === 'frames' ? a.frames[this.frame].ms : a.ms
    if (count <= 1) {
      if (!a.loop) this.timer = window.setTimeout(() => this.finish(), a.kind === 'image' ? 1200 : ms)
      return
    }
    this.timer = window.setTimeout(() => {
      this.frame += 1
      if (this.frame >= count) {
        if (!a.loop) {
          this.finish()
          return
        }
        this.frame = 0
      }
      this.render()
      this.schedule()
    }, ms)
  }

  private finish(): void {
    const name = this.current
    const next = this.anim.then
    this.onEnd?.(name)
    if (next && this.current === name) this.play(next)
  }

  private clear(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
  }

  destroy(): void {
    this.clear()
    this.onEnd = null
  }
}
