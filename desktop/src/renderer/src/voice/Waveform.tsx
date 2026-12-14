// The live waveform at the bottom of the voice panel. Bars follow the real
// microphone loudness (readings from the agent ~31 times a second, smoothed
// by shared/level.ts). Drawn on a canvas in a requestAnimationFrame loop
// that only runs while the panel is open; React never re-renders per frame.

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Envelope } from '@shared/level'

export interface WaveformHandle {
  /** A loudness reading in dBFS. */
  level(db: number): void
  /** Mic is live (true) or closed/not yet open (false). */
  setLive(live: boolean): void
}

interface Props {
  width: number
  height: number
  color: string
  bars?: number
}

interface Jitter {
  dx: number
  scale: number
  tilt: number
}

/** Fixed hand-drawn wobble per bar (seeded, so it never changes between frames). */
function jitterFor(count: number): Jitter[] {
  let seed = 1234567
  const rnd = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  return Array.from({ length: count }, () => ({
    dx: (rnd() * 2 - 1) * 1.5,
    scale: 1 + (rnd() * 2 - 1) * 0.08,
    tilt: ((rnd() * 2 - 1) * 3 * Math.PI) / 180
  }))
}

export const Waveform = forwardRef<WaveformHandle, Props>(function Waveform({ width, height, color, bars = 48 }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const env = useRef(new Envelope())
  const live = useRef(false)
  const jitter = useRef(jitterFor(bars))

  useImperativeHandle(ref, () => ({
    level: (db: number) => env.current.push(db),
    setLive: (on: boolean) => {
      live.current = on
      if (!on) env.current.silence()
    }
  }))

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)
    let raf = 0
    let last = performance.now()
    const step = width / bars
    const mid = height / 2
    const maxH = height - 8

    const draw = (now: number) => {
      const dt = now - last
      last = now
      const level = env.current.step(dt)
      ctx.clearRect(0, 0, width, height)
      ctx.strokeStyle = color
      ctx.lineCap = 'round'
      ctx.lineWidth = 3
      if (!live.current && level < 0.01) {
        // Mic not live yet (or closed): a flat dashed line.
        ctx.setLineDash([6, 8])
        ctx.beginPath()
        ctx.moveTo(6, mid)
        ctx.lineTo(width - 6, mid)
        ctx.stroke()
        ctx.setLineDash([])
      } else {
        const t = now / 1000
        ctx.beginPath()
        for (let i = 0; i < bars; i++) {
          const j = jitter.current[i]
          // Taller in the middle, with a slow travelling ripple so it feels alive.
          const bell = 0.35 + 0.65 * Math.sin((Math.PI * (i + 0.5)) / bars)
          const wave = 0.55 + 0.45 * Math.sin(t * 7 - i * 0.55)
          const h = Math.max(2 + 1.5 * Math.sin(t * 3 + i), level * maxH * bell * wave * j.scale)
          const x = step * (i + 0.5) + j.dx
          const dx = Math.sin(j.tilt) * (h / 2)
          ctx.moveTo(x - dx, mid - h / 2)
          ctx.lineTo(x + dx, mid + h / 2)
        }
        ctx.stroke()
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [width, height, color, bars])

  return <canvas ref={canvasRef} className="voice-wave" style={{ width, height }} aria-hidden />
})
