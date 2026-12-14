// Tests for the v2 changes from the Nov 15 user interviews. Run: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { parse } from 'jsonc-parser'
import { contrastRatio } from '../src/shared/color.ts'
import { entryFor, lastTopic, parseHistory, trimHistory } from '../src/shared/history.ts'
import { isSendKey } from '../src/shared/keys.ts'
import { classifyLine } from '../src/shared/bubbleText.ts'
import { DEFAULT_SETTINGS } from '../src/shared/settings.ts'
import { applyTextSize, currentTextSize, TEXT_SIZES } from '../src/shared/textSize.ts'

// ----- Spec 6: bigger text -------------------------------------------------------

test('text size: defaults are the Medium preset (16 px)', () => {
  assert.equal(DEFAULT_SETTINGS.theme.fontSize, 16)
  assert.equal(DEFAULT_SETTINGS.bubble.maxWidth, TEXT_SIZES.medium.maxWidth)
  assert.equal(DEFAULT_SETTINGS.bubble.answerMaxWidth, TEXT_SIZES.medium.answerMaxWidth)
  assert.equal(currentTextSize(DEFAULT_SETTINGS), 'medium')
})

const SAMPLE = `{
  // ---- Bubble ----
  "bubble": {
    "autoHideMs": 6000,            // messages disappear after this
    "maxWidth": 320,
    "answerMaxWidth": 460
  },
  /* theme block */
  "theme": {
    "fontSize": 16,                 // text size
    "accent": "#3D5AFE"
  }
}
`

test('text size: only three numbers change and every comment survives', () => {
  const out = applyTextSize(SAMPLE, 'large')
  const value = parse(out) as { theme: { fontSize: number; accent: string }; bubble: Record<string, number> }
  assert.equal(value.theme.fontSize, 18)
  assert.equal(value.bubble.maxWidth, 360)
  assert.equal(value.bubble.answerMaxWidth, 520)
  assert.equal(value.bubble.autoHideMs, 6000)
  assert.equal(value.theme.accent, '#3D5AFE')
  for (const comment of ['// ---- Bubble ----', '// messages disappear after this', '/* theme block */', '// text size']) {
    assert.ok(out.includes(comment), `kept ${comment}`)
  }
})

test('text size: adds missing sections and keeps Windows line endings', () => {
  const out = applyTextSize('{\r\n  "pet": { "name": "little-guy" }\r\n}\r\n', 'small')
  const value = parse(out) as { theme: { fontSize: number }; bubble: { maxWidth: number }; pet: { name: string } }
  assert.equal(value.theme.fontSize, 14)
  assert.equal(value.bubble.maxWidth, 280)
  assert.equal(value.pet.name, 'little-guy')
  assert.ok(!/[^\r]\n/.test(out), 'no bare \\n line endings')
})

test('text size: a broken file is never rewritten', () => {
  assert.throws(() => applyTextSize('{ "theme": { "fontSize": 16 ', 'large'), /syntax error/)
})

// ----- Spec 11: one matching accent ----------------------------------------------

test('accent: buttons, highlight and drawings share Little Guy\'s blue', () => {
  const t = DEFAULT_SETTINGS.theme
  assert.equal(t.accent.toUpperCase(), '#002BFF')
  assert.equal(t.highlight.toUpperCase(), t.accent.toUpperCase())
  assert.equal(DEFAULT_SETTINGS.draw.colors.accent.toUpperCase(), t.accent.toUpperCase())
  assert.equal(DEFAULT_SETTINGS.draw.sketchColor.toUpperCase(), t.accent.toUpperCase())
})

test('accent: button text is readable on the accent (WCAG 4.5:1)', () => {
  const ratio = contrastRatio(DEFAULT_SETTINGS.theme.accent, DEFAULT_SETTINGS.theme.accentText)
  assert.ok(ratio !== null && ratio >= 4.5, `contrast ${ratio}`)
  assert.equal(contrastRatio('#FFFFFF', '#000000')?.toFixed(0), '21')
  assert.equal(contrastRatio('not a color', '#fff'), null)
})

test('accent: customize/settings.jsonc matches the defaults', () => {
  const file = parse(readFileSync(new URL('../../customize/settings.jsonc', import.meta.url), 'utf8')) as {
    theme: { accent: string; highlight: string; fontSize: number }
  }
  assert.equal(file.theme.accent.toUpperCase(), DEFAULT_SETTINGS.theme.accent.toUpperCase())
  assert.equal(file.theme.highlight.toUpperCase(), DEFAULT_SETTINGS.theme.accent.toUpperCase())
  assert.equal(file.theme.fontSize, DEFAULT_SETTINGS.theme.fontSize)
})

// ----- Spec 7: history and the chat box ------------------------------------------

const NOW = new Date('2026-12-01T18:00:00Z')

test('history: each kind of reply becomes a readable entry', () => {
  const say = entryFor('what is due?', { id: 'a', type: 'result', action: 'say', text: 'Quiz 4 on Friday', answer: true }, 3, NOW)
  assert.deepEqual(say, { t: NOW.toISOString(), q: 'what is due?', topic: 3, kind: 'answer', a: 'Quiz 4 on Friday' })
  const point = entryFor('where is sort', {
    id: 'b', type: 'result', action: 'point_at', instruction: 'Click Sort.',
    target: { units: 'physical_px', bounds: { x: 0, y: 0, width: 1, height: 1 }, label: 'Sort', source: 'accessibility' }
  }, 3, NOW)
  assert.equal(point?.kind, 'point')
  assert.equal(point?.a, 'Pointed at Sort. Click Sort.')
  const lesson = entryFor('teach me frames', {
    id: 'c', type: 'result', action: 'point_at', instruction: 'Press F.',
    target: { units: 'physical_px', bounds: { x: 0, y: 0, width: 1, height: 1 }, label: 'Frame', source: 'ai-pick' },
    tutorial: { id: 'lesson', title: 'Make a frame', index: 0, total: 4, isLast: false }
  }, 3, NOW)
  assert.equal(lesson?.kind, 'lesson')
  assert.ok(lesson?.a.startsWith('Lesson: Make a frame (4 steps).'))
  assert.equal(entryFor('x', { id: 'd', type: 'error', reason: 'ai_error', message: 'No key' }, 3, NOW)?.kind, 'error')
  assert.equal(entryFor('x', { id: 'e', type: 'cancelled' }, 3, NOW), null)
  assert.equal(entryFor('x', { id: 'f', type: 'result', action: 'none' }, 3, NOW), null)
})

test('history: last 7 days only, newest first, broken lines skipped', () => {
  const line = (t: string, q: string, topic = 1) => JSON.stringify({ t, q, kind: 'answer', a: 'ok', topic })
  const text = [
    line('2026-11-20T10:00:00Z', 'too old'),
    line('2026-11-30T10:00:00Z', 'yesterday', 2),
    '{"t": "2026-12-01T09:00:00Z", "q": "half a li',
    'not json at all',
    line('2026-12-01T17:00:00Z', 'today', 3),
    JSON.stringify({ t: '2026-12-01T12:00:00Z', q: 'missing fields' })
  ].join('\n')
  const out = parseHistory(text, 7, NOW.getTime())
  assert.deepEqual(out.map((e) => e.q), ['today', 'yesterday'])
  assert.equal(lastTopic(text), 3)
})

test('history: the file is trimmed to the newest 500 entries', () => {
  const lines = Array.from({ length: 510 }, (_, i) => JSON.stringify({ t: NOW.toISOString(), q: `q${i}`, kind: 'answer', a: 'a', topic: 1 }))
  const trimmed = trimHistory(lines.join('\n') + '\n', 500)
  assert.ok(trimmed)
  const kept = trimmed!.trim().split('\n')
  assert.equal(kept.length, 500)
  assert.ok(kept[0].includes('"q10"') && kept.at(-1)!.includes('"q509"'))
  assert.equal(trimHistory(lines.slice(0, 20).join('\n'), 500), null)
})

test('chat box: Enter sends, Shift+Enter is a new line, IME composing is ignored', () => {
  assert.equal(isSendKey({ key: 'Enter', shiftKey: false }), true)
  assert.equal(isSendKey({ key: 'Enter', shiftKey: true }), false)
  assert.equal(isSendKey({ key: 'Enter', shiftKey: false, isComposing: true }), false)
  assert.equal(isSendKey({ key: 'a', shiftKey: false }), false)
})

// ----- Spec 3: summaries grouped by source ------------------------------------------

test('summary lines: headers and "+N more" are recognised, normal sentences are not', () => {
  for (const h of ['Calendar:', 'Messages:', 'Email:', 'Due this week:', 'Notion:']) assert.equal(classifyLine(h), 'section', h)
  for (const m of ['+2 more', '+ 3 more', '+10 more items']) assert.equal(classifyLine(m), 'more', m)
  for (const t of [
    '10:00 ACAD 325 lecture',
    'Mom: dinner at 7?',
    'Note: the quiz moved to Friday.',
    'Here is what I found:',
    'Things you need to finish before Friday:',
    'https://example.com:'
  ]) {
    assert.equal(classifyLine(t), 'text', t)
  }
})

// ----- V3: voice questions are marked in history ---------------------------------------
test('history: voice questions carry via "voice", typed ones do not', () => {
  const ev = { id: 'r1', type: 'result', action: 'say', text: 'Hi', answer: true } as const
  const voice = entryFor('where is sort', ev, 1, new Date('2026-12-09T10:00:00Z'), 'voice')
  assert.equal(voice?.via, 'voice')
  const typed = entryFor('where is sort', ev, 1, new Date('2026-12-09T10:00:00Z'))
  assert.equal(typed && 'via' in typed, false)
  const parsed = parseHistory(JSON.stringify(voice) + '\n', 7, Date.parse('2026-12-09T12:00:00Z'))
  assert.equal(parsed[0].via, 'voice')
})
