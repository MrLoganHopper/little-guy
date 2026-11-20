import { app } from 'electron'
import { existsSync } from 'fs'
import { join, resolve } from 'path'

/**
 * The repository root (the folder that holds desktop/, agent/ and customize/).
 * Override with the LITTLE_GUY_ROOT environment variable if you move things.
 */
export function rootDir(): string {
  if (process.env.LITTLE_GUY_ROOT) return resolve(process.env.LITTLE_GUY_ROOT)
  const candidates = [
    resolve(app.getAppPath(), '..'), // dev: desktop/ -> repo root
    resolve(process.resourcesPath ?? '', 'little-guy'), // packaged (future)
    process.cwd(),
    resolve(process.cwd(), '..')
  ]
  return candidates.find((dir) => existsSync(join(dir, 'customize'))) ?? candidates[0]
}

export const paths = {
  get root() {
    return rootDir()
  },
  get customize() {
    return join(rootDir(), 'customize')
  },
  get agent() {
    return join(rootDir(), 'agent')
  },
  get tutorials() {
    return join(rootDir(), 'customize', 'tutorials')
  },
  get logs() {
    return join(rootDir(), 'logs')
  }
}
