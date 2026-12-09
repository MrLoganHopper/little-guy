// How a line of Little Guy's reply is shown in the bubble (pure, unit tested).
// Day summaries group items under short headers like "Calendar:" (Spec 3).

export type LineKind = 'section' | 'more' | 'text'

const SECTION = /^[A-Za-z][A-Za-z0-9&'./ -]{0,28}:$/
const MORE = /^\+\s?\d+\s+more\b/i

/** "Calendar:" -> section header, "+2 more" -> quiet note, anything else -> text. */
export function classifyLine(line: string): LineKind {
  const t = line.trim()
  if (MORE.test(t)) return 'more'
  if (SECTION.test(t) && t.split(/\s+/).length <= 3) return 'section'
  return 'text'
}
