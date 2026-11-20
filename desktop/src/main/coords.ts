// The ONE place where Python's physical pixels become Electron coordinates.
//
// Python (per-monitor DPI aware) reports physical screen pixels.
// Electron positions windows in device-independent pixels (DIP).
// On Windows, screen.screenToDipRect does the conversion per monitor.

import type { Rect } from '../shared/geometry'
import type { ScreenTarget } from '../shared/protocol'

export interface DisplayLike {
  id: number
  bounds: Rect
  workArea: Rect
  scaleFactor: number
}

export interface CoordDeps {
  platform: string
  screenToDipRect?: (rect: Rect) => Rect
  displays: DisplayLike[]
  primaryId: number
}

export function targetToDip(target: ScreenTarget, deps: CoordDeps): Rect {
  const b = target.bounds
  const rect = { x: b.x, y: b.y, width: Math.max(1, b.width), height: Math.max(1, b.height) }
  if (target.units === 'dip') return rect
  if (deps.platform === 'win32' && deps.screenToDipRect) return deps.screenToDipRect(rect)
  // macOS / Linux: physical pixels -> points using the display that contains the rect.
  const display = displayForPhysical(rect, deps)
  const s = display.scaleFactor || 1
  return { x: rect.x / s, y: rect.y / s, width: rect.width / s, height: rect.height / s }
}

function displayForPhysical(rect: Rect, deps: CoordDeps): DisplayLike {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  for (const d of deps.displays) {
    const s = d.scaleFactor || 1
    const b = d.bounds
    if (cx >= b.x * s && cx < (b.x + b.width) * s && cy >= b.y * s && cy < (b.y + b.height) * s) return d
  }
  return deps.displays.find((d) => d.id === deps.primaryId) ?? deps.displays[0]
}

/** Which display holds the centre of a DIP rect (nearest one if none). */
export function displayForDip(rect: Rect, displays: DisplayLike[]): DisplayLike {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  let best = displays[0]
  let bestDist = Infinity
  for (const d of displays) {
    const b = d.bounds
    const dx = Math.max(b.x - cx, 0, cx - (b.x + b.width))
    const dy = Math.max(b.y - cy, 0, cy - (b.y + b.height))
    const dist = dx * dx + dy * dy
    if (dist === 0) return d
    if (dist < bestDist) {
      bestDist = dist
      best = d
    }
  }
  return best
}

/** Global DIP rect -> coordinates inside that display's overlay window. */
export function toOverlayLocal(rect: Rect, display: DisplayLike): Rect {
  return { x: rect.x - display.bounds.x, y: rect.y - display.bounds.y, width: rect.width, height: rect.height }
}
