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
  dipToScreenRect?: (rect: Rect) => Rect
  displays: DisplayLike[]
  primaryId: number
}

export function targetToDip(target: ScreenTarget, deps: CoordDeps): Rect {
  return rectToDip(target.bounds, target.units, deps)
}

/** Any rectangle from Python (physical px unless units say dip) -> global DIP. */
export function rectToDip(b: Rect, units: string | undefined, deps: CoordDeps): Rect {
  const rect = { x: b.x, y: b.y, width: Math.max(1, b.width), height: Math.max(1, b.height) }
  if (units === 'dip') return rect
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

/** Global DIP rect -> physical pixels for Python (the reverse of rectToDip). */
export function dipToPhysical(rect: Rect, deps: CoordDeps): Rect {
  if (deps.platform === 'win32' && deps.dipToScreenRect) return deps.dipToScreenRect(rect)
  const s = displayForDip(rect, deps.displays).scaleFactor || 1
  return { x: rect.x * s, y: rect.y * s, width: rect.width * s, height: rect.height * s }
}

/** Coordinates inside an overlay window -> global DIP. */
export function fromOverlayLocal(rect: Rect, display: DisplayLike): Rect {
  return { x: rect.x + display.bounds.x, y: rect.y + display.bounds.y, width: rect.width, height: rect.height }
}

/** Live Electron screen functions, gathered in one place. */
export function screenDeps(screen: {
  getAllDisplays(): DisplayLike[]
  getPrimaryDisplay(): { id: number }
  screenToDipRect(win: null, rect: Rect): Rect
  dipToScreenRect(win: null, rect: Rect): Rect
}): CoordDeps {
  const win32 = process.platform === 'win32'
  return {
    platform: process.platform,
    screenToDipRect: win32 ? (r) => screen.screenToDipRect(null, r) : undefined,
    dipToScreenRect: win32 ? (r) => screen.dipToScreenRect(null, r) : undefined,
    displays: screen.getAllDisplays(),
    primaryId: screen.getPrimaryDisplay().id
  }
}
