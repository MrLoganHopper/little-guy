// Circle to ask: while this is up, the whole monitor is a sketch pad.
// Draw around something; when you let go, its bounding box becomes the
// question's focus area. Esc or right-click cancels.

import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { Pt } from '@shared/drawing'
import { smoothPath } from './ink'

interface Props {
  color: string
  onDone(points: Pt[]): void
  onCancel(): void
}

export function SketchPad({ color, onDone, onCancel }: Props) {
  const [points, setPoints] = useState<Pt[]>([])
  const drawing = useRef(false)

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onCancel])

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drawing.current = true
    setPoints([{ x: e.clientX, y: e.clientY }])
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drawing.current) return
    setPoints((p) => {
      const last = p[p.length - 1]
      if (last && Math.hypot(last.x - e.clientX, last.y - e.clientY) < 3) return p
      return p.length > 2000 ? p : [...p, { x: e.clientX, y: e.clientY }]
    })
  }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (!drawing.current) return
    drawing.current = false
    e.currentTarget.releasePointerCapture(e.pointerId)
    onDone([...points, { x: e.clientX, y: e.clientY }])
  }

  return (
    <div
      className="sketch-pad"
      data-interactive
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onContextMenu={(e) => {
        e.preventDefault()
        onCancel()
      }}
    >
      <div className="sketch-hint">Circle what you want to ask about · Esc to cancel</div>
      <svg width="100%" height="100%">
        <path d={smoothPath(points)} fill="none" stroke={color} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  )
}
