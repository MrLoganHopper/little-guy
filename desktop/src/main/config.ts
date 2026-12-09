// Loads customize/settings.jsonc and the active pet, and hot-reloads them
// whenever anything in customize/ changes. Save a file -> Little Guy updates.

import { EventEmitter } from 'events'
import { existsSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from 'fs'
import { parse, printParseErrorCode, type ParseError } from 'jsonc-parser'
import { join } from 'path'
import { DEFAULT_SETTINGS, deepMerge, type Settings } from '../shared/settings'
import { normalizePet, type NormalizedPet, type PetManifest } from '../shared/pet'
import { applyTextSize, type TextSize } from '../shared/textSize'
import { log } from './log'
import { paths } from './paths'

export interface LoadedConfig {
  settings: Settings
  pet: NormalizedPet | null
  petError: string | null
  settingsError: string | null
  revision: number
}

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split('\n').length
}

export function readJsonc(file: string): unknown {
  const text = readFileSync(file, 'utf8')
  const errors: ParseError[] = []
  const value = parse(text, errors, { allowTrailingComma: true })
  if (errors.length) {
    const e = errors[0]
    throw new Error(`${printParseErrorCode(e.error)} on line ${lineOf(text, e.offset)}`)
  }
  return value
}

/**
 * Right-click > Text size. Edits three numbers in settings.jsonc and keeps its
 * comments; the file watcher then reloads every overlay. Returns an error
 * message, or null when it worked.
 */
export function setTextSize(size: TextSize): string | null {
  const file = join(paths.customize, 'settings.jsonc')
  try {
    const before = existsSync(file) ? readFileSync(file, 'utf8') : '{}\n'
    const after = applyTextSize(before, size)
    const tmp = `${file}.tmp`
    writeFileSync(tmp, after, 'utf8')
    renameSync(tmp, file)
    log('config', `text size -> ${size}`)
    return null
  } catch (err) {
    log('config', 'text size change failed:', (err as Error).message)
    return `I couldn't change the text size (${(err as Error).message}). Change theme.fontSize in settings.jsonc instead.`
  }
}

export class ConfigStore extends EventEmitter {
  current: LoadedConfig = {
    settings: DEFAULT_SETTINGS,
    pet: null,
    petError: null,
    settingsError: null,
    revision: 0
  }
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null

  load(): LoadedConfig {
    const revision = this.current.revision + 1
    let settings = this.current.revision ? this.current.settings : DEFAULT_SETTINGS
    let settingsError: string | null = null

    const settingsFile = join(paths.customize, 'settings.jsonc')
    if (existsSync(settingsFile)) {
      try {
        settings = deepMerge(DEFAULT_SETTINGS, readJsonc(settingsFile))
      } catch (err) {
        settingsError = `settings.jsonc: ${(err as Error).message}. Using the last good settings.`
        log('config', settingsError)
      }
    }

    let pet: NormalizedPet | null = this.current.pet
    let petError: string | null = null
    try {
      pet = this.loadPet(settings.pet.name, settings.pet.scale, revision)
      for (const w of pet.warnings) log('pet', w)
    } catch (err) {
      petError = `Pet "${settings.pet.name}": ${(err as Error).message}`
      log('config', petError)
    }

    this.current = { settings, pet, petError, settingsError, revision }
    return this.current
  }

  private loadPet(name: string, scale: number, revision: number): NormalizedPet {
    const dir = join(paths.customize, 'pets', name)
    const file = ['pet.jsonc', 'pet.json'].map((f) => join(dir, f)).find(existsSync)
    if (!file) throw new Error(`no pet.json in customize/pets/${name}`)
    const manifest = readJsonc(file) as PetManifest
    // ?v= busts the image cache so edited art shows up immediately.
    const urlFor = (asset: string) =>
      `lg://pets/${encodeURIComponent(name)}/${asset.split('/').map(encodeURIComponent).join('/')}?v=${revision}`
    for (const spec of Object.values(manifest.animations ?? {})) {
      const files = [
        ...(spec.frames ?? []).map((f) => (typeof f === 'string' ? f : f.file)),
        ...(spec.image ? [spec.image] : []),
        ...(spec.sheet ? [spec.sheet.file] : [])
      ]
      for (const f of files) {
        if (!existsSync(join(dir, f))) log('pet', `missing file: customize/pets/${name}/${f}`)
      }
    }
    return normalizePet(name, manifest, urlFor, scale)
  }

  watch(): void {
    if (this.watcher) return
    try {
      this.watcher = watch(paths.customize, { recursive: true }, (_event, filename) => {
        if (filename && /(^|[\\/])\./.test(filename)) return // ignore editor temp files
        // Python manages these itself; reloading every overlay for them would be wasted work.
        if (filename && /permissions\.jsonc(\.tmp)?$/.test(filename)) return
        if (this.timer) clearTimeout(this.timer)
        this.timer = setTimeout(() => {
          log('config', `change detected (${filename ?? '?'}), reloading`)
          this.emit('changed', this.load())
        }, 250)
      })
    } catch (err) {
      log('config', 'live reload unavailable:', (err as Error).message)
    }
  }

  close(): void {
    this.watcher?.close()
    this.watcher = null
  }
}
