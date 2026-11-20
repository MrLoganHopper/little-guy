import type { Rect } from '@shared/geometry'

export function Highlight({ rect, padding, style }: { rect: Rect; padding: number; style: 'pulse' | 'solid' }) {
  return (
    <div
      className={`highlight ${style}`}
      style={{
        transform: `translate3d(${rect.x - padding}px, ${rect.y - padding}px, 0)`,
        width: rect.width + padding * 2,
        height: rect.height + padding * 2
      }}
    />
  )
}
