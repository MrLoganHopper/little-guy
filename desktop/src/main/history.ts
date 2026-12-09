// Reads and writes logs/history.jsonl (your questions and Little Guy's answers).
// It stays on this computer: logs/ is in .gitignore. Approval prompts and raw
// tool results are never saved, only the question and the final answer.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { appendFile } from 'fs/promises'
import { join } from 'path'
import { HISTORY_DAYS, lastTopic, parseHistory, trimHistory, type HistoryEntry } from '../shared/history'
import { log } from './log'
import { paths } from './paths'

export function historyFile(): string {
  return join(paths.logs, 'history.jsonl')
}

let queue: Promise<void> = Promise.resolve()

/** Append one entry. Writes are queued so two answers never interleave. */
export function appendHistory(entry: HistoryEntry): void {
  const line = JSON.stringify(entry) + '\n'
  queue = queue
    .then(async () => {
      mkdirSync(paths.logs, { recursive: true })
      await appendFile(historyFile(), line, 'utf8')
    })
    .catch((err) => log('history', 'could not save:', (err as Error).message))
}

function readText(): string {
  const file = historyFile()
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

export async function readHistory(days = HISTORY_DAYS): Promise<HistoryEntry[]> {
  await queue
  try {
    return parseHistory(readText(), days)
  } catch (err) {
    log('history', 'could not read:', (err as Error).message)
    return []
  }
}

/** On startup: keep the file small, and return the last topic number used. */
export function prepareHistory(): number {
  try {
    const text = readText()
    const trimmed = trimHistory(text)
    if (trimmed !== null) writeFileSync(historyFile(), trimmed, 'utf8')
    return lastTopic(trimmed ?? text)
  } catch (err) {
    log('history', 'could not trim:', (err as Error).message)
    return 0
  }
}

export async function clearHistory(): Promise<void> {
  await queue
  rmSync(historyFile(), { force: true })
  log('history', 'cleared')
}
