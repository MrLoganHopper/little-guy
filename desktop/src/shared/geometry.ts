// Pure geometry helpers shared by main and renderer (and unit tested).

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

export interface Pose {
  /** Top-left of the pet box, overlay-local pixels. */
  x: number
  y: number
  facing: 1 | -1
  /** Where the fingertip ended up (may differ from the target if clamped). */
  tipX: number
  tipY: number
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/**
 * Where should the pet stand so its fingertip touches the target?
 *
 * The tip aims at the bottom-centre of the target so the pet's body sits
 * below the control instead of covering it. If there's no room to the left,
 * the pet faces left (mirrored). If there's no room below, it aims at the
 * left edge from the side instead.
 */
export function pointPose(target: Rect, pet: Size, pointer: { x: number; y: number }, area: Rect): Pose {
  const tipRight = { x: pointer.x * pet.width, y: pointer.y * pet.height }
  const tipLeft = { x: (1 - pointer.x) * pet.width, y: pointer.y * pet.height }

  let aimX = target.x + target.width / 2
  let aimY = target.y + target.height
  // Very wide targets (search boxes): aim near the left third instead of the middle.
  if (target.width > pet.width * 2) aimX = target.x + Math.min(target.width / 3, pet.width)

  const roomBelow = area.y + area.height - aimY
  if (roomBelow < pet.height - tipRight.y) {
    // Not enough room under the target: come from the left side, aiming at its left edge.
    aimX = target.x
    aimY = target.y + target.height / 2
  }

  let facing: 1 | -1 = 1
  let tip = tipRight
  if (aimX - tip.x < area.x) {
    facing = -1
    tip = tipLeft
    if (roomBelow < pet.height - tipRight.y) aimX = target.x + target.width
  }

  const x = clamp(aimX - tip.x, area.x, area.x + area.width - pet.width)
  const y = clamp(aimY - tip.y, area.y, area.y + area.height - pet.height)
  return { x, y, facing, tipX: x + tip.x, tipY: y + tip.y }
}

/** Travel time for a move, so short hops are snappy and long trips are capped. */
export function travelMs(distance: number, speedPxPerSec: number, maxMs: number): number {
  if (distance <= 0.5) return 0
  return clamp((distance / Math.max(speedPxPerSec, 1)) * 1000, 120, maxMs)
}

export function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
}
