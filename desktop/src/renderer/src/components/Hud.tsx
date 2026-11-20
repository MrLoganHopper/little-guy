import type { HudInfo } from '@shared/ipc'

export function Hud({ info, lines }: { info: HudInfo | null; lines: string[] }) {
  return (
    <div className="hud">
      <div>agent: {info?.agent ?? '...'}</div>
      <div>last: {info?.lastEvent || '-'}</div>
      {lines.map((l) => (
        <div key={l}>{l}</div>
      ))}
    </div>
  )
}
