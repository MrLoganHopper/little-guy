// The whiteboard card: a small sheet of paper next to Little Guy where he
// sketches diagrams. Drag it by the title bar; X closes it.

import { useRef, useState, type PointerEvent } from 'react'
import type { BoardPlacement } from '@shared/drawing'
import type { Settings } from '@shared/settings'
import type { BuiltBoard } from './build'
import { InkLayer } from './InkLayer'

interface Props {
  title: string
  built: BuiltBoard
  placement: BoardPlacement
  beat: number
  instant: boolean
  settings: Settings
  onClose(): void
}

export function Whiteboard({ title, built, placement, beat, instant, settings, onClose }: Props) {
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  const { layout } = built
  const w = layout.width * placement.scale
  const h = layout.height * placement.scale

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { sx: e.clientX, sy: e.clientY, ox: offset.x, oy: offset.y }
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (d) setOffset({ x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy })
  }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }

  return (
    <div
      className="board"
      data-interactive
      style={{ transform: `translate3d(${placement.x + offset.x}px, ${placement.y + offset.y}px, 0)`, width: w }}
    >
      <div className="board-title" onPointerDown={down} onPointerMove={move} onPointerUp={up}>
        <span style={{ fontFamily: settings.draw.font }}>{title || 'Whiteboard'}</span>
        <button className="board-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <svg width={w} height={h} viewBox={`0 0 ${layout.width} ${layout.height}`} className="board-sheet">
        <InkLayer strokes={built.strokes} captions={built.captions} beat={beat} instant={instant} font={settings.draw.font} />
      </svg>
    </div>
  )
}
