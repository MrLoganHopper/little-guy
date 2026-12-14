// Which Python to start (shared by the agent and the push-to-talk key helper).
// Order: agent.python from settings.jsonc, the agent/.venv, then the system.

import { existsSync } from 'fs'
import { join } from 'path'
import { paths } from './paths'

export interface PythonCandidate {
  cmd: string
  args: string[]
}

export function pythonCandidates(configured: string): PythonCandidate[] {
  const list: PythonCandidate[] = []
  if (configured) list.push({ cmd: configured, args: [] })
  const venv =
    process.platform === 'win32'
      ? join(paths.agent, '.venv', 'Scripts', 'python.exe')
      : join(paths.agent, '.venv', 'bin', 'python')
  if (existsSync(venv)) list.push({ cmd: venv, args: [] })
  if (process.platform === 'win32') {
    list.push({ cmd: 'python', args: [] }, { cmd: 'py', args: ['-3'] })
  } else {
    list.push({ cmd: 'python3', args: [] }, { cmd: 'python', args: [] })
  }
  return list
}
