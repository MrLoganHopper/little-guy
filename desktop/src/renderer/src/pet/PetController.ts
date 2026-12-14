// Little Guy's body: where he is, which way he faces, what he's doing,
// and how he travels. Rendering is a CSS transform on one element, so
// movement never triggers layout or React re-renders.
//
// Tweak the feel in customize/settings.jsonc ("behavior"), not here.

import { easeInOut, pointPose, travelMs, type Rect } from '@shared/geometry'
import type { NormalizedPet, PetState } from '@shared/pet'
import type { MovementStyle, Settings } from '@shared/settings'
import { SpriteAnimator } from './SpriteAnimator'

interface Move {
  fromX: number
  fromY: number
  toX: number
  toY: number
  start: number
  duration: number
  arc: number
  linear: boolean
  resolve: (arrived: boolean) => void
}

export class PetController {
  x = 0
  y = 0
  facing: 1 | -1 = 1
  state: PetState = 'idle'
  home: { x: number; y: number } | null = null
  readonly animator: SpriteAnimator
  private move: Move | null = null
  private raf: number | null = null
  private lastActivity = performance.now()
  private wanderTimer: number | null = null
  private busy = false
  /** The voice panel is open: no wandering, no naps, no hint. */
  voiceActive = false
  /** Called whenever the pet comes to rest somewhere new. */
  onRest: ((x: number, y: number) => void) | null = null

  constructor(
    private root: HTMLElement,
    private flipper: HTMLElement,
    sprite: HTMLElement,
    motion: HTMLElement,
    public pet: NormalizedPet,
    public settings: Settings,
    private area: () => Rect
  ) {
    this.animator = new SpriteAnimator(sprite, motion)
    void this.animator.setPet(pet)
    this.scheduleWander()
  }

  // ----- configuration -----------------------------------------------------
  setPet(pet: NormalizedPet): void {
    const groundedBefore = Math.abs(this.y - this.groundY()) < 2
    this.pet = pet
    void this.animator.setPet(pet)
    if (groundedBefore) this.place(this.x, this.groundY())
    else this.place(this.x, this.y)
  }

  setSettings(settings: Settings): void {
    this.settings = settings
    this.scheduleWander()
  }

  // ----- basics ------------------------------------------------------------
  groundY(): number {
    const a = this.area()
    return a.y + a.height - this.pet.height
  }

  startPosition(): { x: number; y: number } {
    const a = this.area()
    const where = this.settings.pet.startPosition
    const x =
      where === 'bottom-left'
        ? a.x + 24
        : where === 'center'
          ? a.x + a.width / 2 - this.pet.width / 2
          : a.x + a.width - this.pet.width - 24
    return { x, y: this.groundY() }
  }

  place(x: number, y: number): void {
    this.x = x
    this.y = y
    this.apply()
  }

  private apply(): void {
    this.root.style.transform = `translate3d(${Math.round(this.x)}px, ${Math.round(this.y)}px, 0)`
  }

  face(dir: 1 | -1): void {
    if (dir === this.facing) return
    this.facing = dir
    this.flipper.style.transform = dir < 0 && this.pet.flipForLeft ? 'scaleX(-1)' : ''
    this.flipper.dataset.facing = dir < 0 ? 'left' : 'right'
  }

  setState(state: PetState, restart = false): void {
    this.state = state
    this.root.dataset.state = state
    this.animator.play(state, restart)
    if (state !== 'sleep') this.touch()
  }

  /** Mark user activity (resets the sleep and wander clocks). */
  touch(): void {
    this.lastActivity = performance.now()
    if (this.state === 'sleep') this.setState('idle')
  }

  setBusy(busy: boolean): void {
    this.busy = busy
    if (busy) this.touch()
  }

  get isBusy(): boolean {
    return this.busy
  }

  get grounded(): boolean {
    return Math.abs(this.y - this.groundY()) < 2
  }

  /** Little Guy's box on the overlay, for the morph into the voice panel. */
  rect(): Rect {
    return { x: this.x, y: this.y, width: this.pet.width, height: this.pet.height }
  }

  /** Push-to-talk started or ended: freeze idle life while the panel is up. */
  setVoiceActive(active: boolean): void {
    this.voiceActive = active
    if (active) {
      this.cancelMove()
      this.setBusy(true)
    } else {
      this.setBusy(false)
    }
  }

  // ----- movement ----------------------------------------------------------
  moveTo(x: number, y: number, style: MovementStyle = this.settings.behavior.movement): Promise<boolean> {
    this.cancelMove()
    const a = this.area()
    x = Math.max(a.x - this.pet.width / 2, Math.min(x, a.x + a.width - this.pet.width / 2))
    const dx = x - this.x
    const dy = y - this.y
    const dist = Math.hypot(dx, dy)
    if (Math.abs(dx) > 2) this.face(dx < 0 ? -1 : 1)

    if (style === 'teleport' || dist < 2) {
      if (style === 'teleport' && dist >= 2) this.poof()
      this.place(x, y)
      return Promise.resolve(true)
    }

    const b = this.settings.behavior
    const speed = style === 'fly' ? b.flySpeed : b.walkSpeed
    const duration = travelMs(dist, speed, b.maxTravelMs)
    const arc = style === 'fly' ? Math.min(160, dist * 0.3) : Math.min(24, dist * 0.04)
    this.setState(style === 'fly' ? 'fly' : 'walk')

    return new Promise((resolve) => {
      this.move = { fromX: this.x, fromY: this.y, toX: x, toY: y, start: performance.now(), duration, arc, linear: false, resolve }
      this.raf = requestAnimationFrame(this.step)
    })
  }

  private step = (now: number): void => {
    const m = this.move
    if (!m) return
    const t = Math.min(1, (now - m.start) / m.duration)
    const e = m.linear ? t : easeInOut(t)
    this.x = m.fromX + (m.toX - m.fromX) * e
    this.y = m.fromY + (m.toY - m.fromY) * e - m.arc * Math.sin(Math.PI * t)
    this.apply()
    if (t < 1) {
      this.raf = requestAnimationFrame(this.step)
      return
    }
    this.move = null
    this.raf = null
    m.resolve(true)
  }

  cancelMove(): void {
    if (this.raf !== null) cancelAnimationFrame(this.raf)
    this.raf = null
    const m = this.move
    this.move = null
    m?.resolve(false)
  }

  get moving(): boolean {
    return this.move !== null
  }

  /** Drop to the ground with a little gravity, if enabled. */
  async fall(): Promise<void> {
    const ground = this.groundY()
    if (!this.settings.behavior.gravity || this.y >= ground - 1) {
      this.rest()
      return
    }
    this.cancelMove()
    this.setState('fall')
    const dist = ground - this.y
    const duration = Math.min(700, Math.sqrt(dist) * 22)
    await new Promise<boolean>((resolve) => {
      this.move = { fromX: this.x, fromY: this.y, toX: this.x, toY: ground, start: performance.now(), duration, arc: 0, linear: true, resolve }
      // gravity: ease-in on y
      const tick = (now: number) => {
        const m = this.move
        if (!m) return
        const t = Math.min(1, (now - m.start) / m.duration)
        this.y = m.fromY + (m.toY - m.fromY) * t * t
        this.apply()
        if (t < 1) this.raf = requestAnimationFrame(tick)
        else {
          this.move = null
          this.raf = null
          m.resolve(true)
        }
      }
      this.raf = requestAnimationFrame(tick)
    })
    this.rest()
  }

  /** Remember the current spot as home and settle into idle. */
  rest(): void {
    if (Math.abs(this.y - this.groundY()) < 2) this.home = { x: this.x, y: this.y }
    this.setState('idle')
    this.onRest?.(this.x, this.y)
  }

  async goHome(): Promise<void> {
    const home = this.home ?? this.startPosition()
    const arrived = await this.moveTo(home.x, this.groundY())
    if (arrived) this.rest()
  }

  poof(): void {
    this.root.classList.remove('poof')
    void this.root.offsetWidth // restart the CSS animation
    this.root.classList.add('poof')
  }

  /** Travel to a target rect and point at it. Resolves when he's pointing. */
  async pointAt(target: Rect): Promise<boolean> {
    if (!this.home && Math.abs(this.y - this.groundY()) < 2) this.home = { x: this.x, y: this.y }
    const pose = pointPose(target, this.pet, this.pet.pointer, this.area())
    const arrived = await this.moveTo(pose.x, pose.y)
    if (!arrived) return false
    this.face(pose.facing)
    this.setState('point', true)
    return true
  }

  // ----- idle life -----------------------------------------------------------
  private scheduleWander(): void {
    if (this.wanderTimer !== null) window.clearTimeout(this.wanderTimer)
    const [lo, hi] = this.settings.behavior.wanderEveryMs
    const wait = lo + Math.random() * Math.max(0, hi - lo)
    this.wanderTimer = window.setTimeout(() => this.idleTick(), Math.max(2000, wait))
  }

  private idleTick(): void {
    const b = this.settings.behavior
    const idle = this.state === 'idle' && !this.busy && !this.moving && !this.voiceActive
    const since = performance.now() - this.lastActivity
    if (idle && b.sleepAfterMs > 0 && since > b.sleepAfterMs) {
      this.setState('sleep')
    } else if (idle && b.wander && Math.abs(this.y - this.groundY()) < 2) {
      const a = this.area()
      const span = Math.min(260, a.width / 4)
      const x = Math.max(a.x, Math.min(a.x + a.width - this.pet.width, this.x + (Math.random() * 2 - 1) * span))
      const keepAwake = this.lastActivity
      void this.moveTo(x, this.groundY(), 'walk').then((ok) => {
        if (ok) this.rest()
        this.lastActivity = keepAwake // wandering isn't user activity
      })
    }
    this.scheduleWander()
  }

  destroy(): void {
    this.cancelMove()
    if (this.wanderTimer !== null) window.clearTimeout(this.wanderTimer)
    this.animator.destroy()
  }
}
