import { appendFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { paths } from './paths'

let file: string | null = null

function target(): string | null {
  if (file) return file
  try {
    mkdirSync(paths.logs, { recursive: true })
    file = join(paths.logs, 'little-guy.log')
  } catch {
    file = null
  }
  return file
}

export function log(scope: string, ...parts: unknown[]): void {
  const text = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')
  const line = `${new Date().toISOString()} [${scope}] ${text}`
  console.log(line)
  const f = target()
  if (f) {
    try {
      appendFileSync(f, line + '\n')
    } catch {
      /* logging must never crash the app */
    }
  }
}
