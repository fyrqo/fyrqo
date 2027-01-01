/**
 * Mozilla's translation models and the engine that runs them, as Firefox has them: fetched once, checked, and kept in
 * a folder. Models: MPL-2.0. Engine: `@browsermt/bergamot-translator`, MPL-2.0.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  TRANSLATOR_ENGINE,
  TRANSLATOR_ENGINE_HASH,
  TRANSLATOR_MODELS,
} from '#config/defaults-translator'
import { isRecord } from '#config/guards'

/** The files of one direction, on disk. */
export interface ModelFiles {
  model: string
  shortlist: string
  /** One for both languages, or one for each. */
  vocabularies: string[]
}
export interface EngineFiles {
  code: string
  wasm: string
}

interface Model {
  from: string
  to: string
  files: Record<string, { path: string; hash?: string }>
}

const LIST = 'models.json'
const PARTS = { model: 'model', shortlist: 'lexicalShortlist' } as const

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The newest released model of each direction, by `en-de`. */
export function releasedModels(list: unknown): { base: string; models: Map<string, Model> } {
  const models = new Map<string, Model>()
  const all = isRecord(list) && isRecord(list.models) ? Object.values(list.models).flat() : []
  for (const m of all) {
    if (!isRecord(m) || m.releaseStatus !== 'Release' || !isRecord(m.files)) continue
    const from = text(m.sourceLanguage)
    const to = text(m.targetLanguage)
    const files: Model['files'] = {}
    for (const [name, f] of Object.entries(m.files))
      if (isRecord(f)) {
        const hash = text(f.uncompressedHash)
        files[name] = { path: text(f.path), ...(hash ? { hash } : {}) }
      }
    // The list has the better of two first.
    if (from && to && !models.has(`${from}-${to}`)) models.set(`${from}-${to}`, { from, to, files })
  }
  return { base: isRecord(list) ? text(list.baseUrl) : '', models }
}

export class ModelStore {
  private readonly get: (url: string) => Promise<Response>
  private list: ReturnType<typeof releasedModels> | undefined
  private readonly loading = new Map<string, Promise<ModelFiles>>()

  constructor(
    private readonly folder: string,
    private readonly log: (message: string) => void,
    get?: (url: string) => Promise<Response>,
  ) {
    this.get = get ?? ((url) => fetch(url))
  }

  /** Reads which models there are: from Mozilla, or without a network as it was the last time. */
  async open(): Promise<void> {
    mkdirSync(this.folder, { recursive: true })
    const file = join(this.folder, LIST)
    try {
      const response = await this.get(TRANSLATOR_MODELS)
      if (!response.ok) throw new Error(`${TRANSLATOR_MODELS} answered ${response.status}`)
      const body = await response.text()
      this.list = releasedModels(JSON.parse(body))
      keep(file, body)
    } catch (e) {
      if (!existsSync(file)) throw e
      this.list = releasedModels(JSON.parse(readFileSync(file, 'utf8')))
    }
  }

  /** The languages English can be translated into, and those that can be translated into English. */
  languages(): { from: string[]; to: string[] } {
    const all = [...(this.list?.models.values() ?? [])]
    return {
      from: ['en', ...all.filter((m) => m.to === 'en').map((m) => m.from)].sort(),
      to: ['en', ...all.filter((m) => m.from === 'en').map((m) => m.to)].sort(),
    }
  }

  /** The directions from one language to another: one, or two through English. Nothing when there is no way. */
  way(from: string, to: string): string[] | undefined {
    const [a, b] = [this.code(from, 'from'), this.code(to, 'to')]
    if (a === b) return []
    const way = a === 'en' || b === 'en' ? [`${a}-${b}`] : [`${a}-en`, `en-${b}`]
    return way.every((w) => this.list?.models.has(w)) ? way : undefined
  }
  /** A locale as the models name it: `pt-BR` is `pt`, and Chinese has one for each script. */
  private code(locale: string, side: 'from' | 'to'): string {
    const { language, script } = new Intl.Locale(locale).maximize()
    const known = new Set(this.languages()[side])
    // Norwegian is Bokmål where nothing else is said.
    const base = language === 'no' ? 'nb' : language
    const exact = `${base}_${script}`.toLowerCase()
    return known.has(exact) ? exact : base
  }

  /** The files of a direction, fetched at its first use. */
  files(way: string): Promise<ModelFiles> {
    const running = this.loading.get(way)
    if (running) return running
    const work = this.fetchModel(way)
    this.loading.set(way, work)
    // The next one tries again.
    work.catch(() => this.loading.delete(way))
    return work
  }

  private async fetchModel(way: string): Promise<ModelFiles> {
    const model = this.list?.models.get(way)
    if (!model) throw new Error(`There is no model for ${way}`)
    const one = async (part: string): Promise<string | undefined> => {
      const file = model.files[part]
      if (!file) return undefined
      // The path names the version: a new model is a new file.
      const at = join(this.folder, `${way}.${part}.${sha256(file.path).slice(0, 16)}`)
      if (existsSync(at)) return at
      this.log(`fetching ${way} ${part}`)
      const response = await this.get(`${this.list?.base}/${file.path}`)
      if (!response.ok) throw new Error(`${file.path} answered ${response.status}`)
      const raw = new Uint8Array(await response.arrayBuffer())
      const bytes = file.path.endsWith('.gz') ? gunzipSync(raw) : raw
      if (file.hash && sha256(bytes) !== file.hash)
        throw new Error(`${file.path} is not the file that Mozilla lists: its hash differs`)
      keep(at, bytes)
      return at
    }
    const [weights, shortlist, both, source, target] = await Promise.all(
      [PARTS.model, PARTS.shortlist, 'vocab', 'srcVocab', 'trgVocab'].map(one),
    )
    const vocabularies = (both ? [both] : [source, target]).filter((v) => v !== undefined)
    if (!weights || !shortlist || !vocabularies.length)
      throw new Error(`The model ${way} has files this version does not know`)
    return { model: weights, shortlist, vocabularies }
  }

  /** The engine, from npm: one version, by its hash. */
  async engine(): Promise<EngineFiles> {
    const code = join(
      this.folder,
      `engine.${TRANSLATOR_ENGINE_HASH.slice(0, 16).replace(/\W/g, '')}.js`,
    )
    const wasm = code.replace(/js$/, 'wasm')
    if (existsSync(code) && existsSync(wasm)) return { code, wasm }
    this.log('fetching the engine')
    const response = await this.get(TRANSLATOR_ENGINE)
    if (!response.ok) throw new Error(`${TRANSLATOR_ENGINE} answered ${response.status}`)
    const packed = new Uint8Array(await response.arrayBuffer())
    if (createHash('sha512').update(packed).digest('base64') !== TRANSLATOR_ENGINE_HASH)
      throw new Error(`${TRANSLATOR_ENGINE} is not the file this version was made for`)
    const files = tarFiles(gunzipSync(packed))
    const named = (end: string): Uint8Array => {
      const found = [...files].find(([name]) => name.endsWith(end))
      if (!found) throw new Error(`The engine has no ${end}`)
      return found[1]
    }
    keep(wasm, named('bergamot-translator-worker.wasm'))
    keep(code, named('bergamot-translator-worker.js'))
    return { code, wasm }
  }
}

const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex')

/** Writes a file so that no one sees half of it. */
function keep(file: string, data: string | Uint8Array): void {
  const part = `${file}.${process.pid}.part`
  writeFileSync(part, data)
  renameSync(part, file)
}

/** The files of a tar archive, by their names. */
export function tarFiles(tar: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>()
  const field = (from: number, length: number): string =>
    new TextDecoder().decode(tar.subarray(from, from + length)).replace(/\0.*$/s, '')
  for (let at = 0; at + 512 <= tar.length; ) {
    const name = field(at, 100)
    if (!name) break
    const size = Number.parseInt(field(at + 124, 12).trim(), 8) || 0
    if (/^0?$/.test(field(at + 156, 1))) files.set(name, tar.subarray(at + 512, at + 512 + size))
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}
