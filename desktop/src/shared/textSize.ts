// Text size presets for the bubble (right-click > Text size).
// Pure logic so it can be unit tested without Electron.

import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import type { Settings } from './settings'

export type TextSize = 'small' | 'medium' | 'large'

export interface TextSizePreset {
  label: string
  fontSize: number
  maxWidth: number
  answerMaxWidth: number
}

export const TEXT_SIZES: Record<TextSize, TextSizePreset> = {
  small: { label: 'Small', fontSize: 14, maxWidth: 280, answerMaxWidth: 400 },
  medium: { label: 'Medium', fontSize: 16, maxWidth: 320, answerMaxWidth: 460 },
  large: { label: 'Large', fontSize: 18, maxWidth: 360, answerMaxWidth: 520 }
}

/** Which preset the current settings use, by font size (null if it's a custom size). */
export function currentTextSize(settings: Pick<Settings, 'theme'>): TextSize | null {
  for (const [name, preset] of Object.entries(TEXT_SIZES) as [TextSize, TextSizePreset][]) {
    if (preset.fontSize === settings.theme.fontSize) return name
  }
  return null
}

/**
 * Change only theme.fontSize, bubble.maxWidth and bubble.answerMaxWidth in the
 * text of settings.jsonc. Comments and everything else stay as they are.
 * Throws if the file doesn't parse, so we never write a broken file.
 */
export function applyTextSize(text: string, size: TextSize): string {
  const errors: ParseError[] = []
  parse(text, errors, { allowTrailingComma: true })
  if (errors.length) throw new Error('settings.jsonc has a syntax error, so I left it alone')
  const preset = TEXT_SIZES[size]
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol }
  let out = text
  const set = (path: (string | number)[], value: number) => {
    out = applyEdits(out, modify(out, path, value, { formattingOptions }))
  }
  set(['theme', 'fontSize'], preset.fontSize)
  set(['bubble', 'maxWidth'], preset.maxWidth)
  set(['bubble', 'answerMaxWidth'], preset.answerMaxWidth)
  return out
}
