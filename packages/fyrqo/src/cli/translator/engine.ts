/** One worker of the translator: Mozilla's engine as WebAssembly, on one CPU. */
import { readFileSync } from 'node:fs'
import { UNESCAPED } from '#config/text'
import type { EngineFiles, ModelFiles } from './models.ts'

/** Texts of one direction, or of two after each other. */
export interface EngineTask {
  id: number
  way: string[]
  files: ModelFiles[]
  texts: string[]
}
export type EngineReply = { id: number } & ({ texts: string[] } | { error: string })

interface Deletable {
  delete(): void
}
interface List<T> extends Deletable {
  push_back(value: T): void
  size(): number
  get(index: number): T
}
interface Memory extends Deletable {
  getByteArrayView(): Uint8Array
}
type Model = Deletable
interface Options {
  qualityScores: boolean
  alignment: boolean
  html: boolean
}
interface Answer {
  getTranslatedText(): string
}
interface Service {
  translate(model: Model, texts: List<string>, options: List<Options>): List<Answer>
  translateViaPivoting(
    first: Model,
    second: Model,
    texts: List<string>,
    options: List<Options>,
  ): List<Answer>
}
interface Engine {
  AlignedMemory: new (size: number, alignment: number) => Memory
  AlignedMemoryList: new () => List<Memory>
  TranslationModel: new (
    config: string,
    model: Memory,
    shortlist: Memory,
    vocabularies: List<Memory>,
    quality: null,
  ) => Model
  BlockingService: new (options: { cacheSize: number }) => Service
  VectorString: new () => List<string>
  VectorResponseOptions: new () => List<Options>
}

const CONFIG = `beam-size: 1
normalize: 1.0
word-penalty: 0
max-length-break: 128
mini-batch-words: 1024
workspace: 32
max-length-factor: 2.0
skip-cost: true
cpu-threads: 0
quiet: true
quiet-translation: true
gemm-precision: int8shiftAlphaAll
alignment: soft
`

/** Firefox has these built in. The engine brings its own for everywhere else, under other names. */
const MULTIPLY = {
  int8_prepare_a: 'int8PrepareAFallback',
  int8_prepare_b: 'int8PrepareBFallback',
  int8_prepare_b_from_transposed: 'int8PrepareBFromTransposedFallback',
  int8_prepare_b_from_quantized_transposed: 'int8PrepareBFromQuantizedTransposedFallback',
  int8_prepare_bias: 'int8PrepareBiasFallback',
  int8_multiply_and_add_bias: 'int8MultiplyAndAddBiasFallback',
  int8_select_columns_of_b: 'int8SelectColumnsOfBFallback',
}

const isEngine = (value: object): value is Engine =>
  'BlockingService' in value && 'TranslationModel' in value && 'AlignedMemory' in value

type Exports = Record<string, (...args: number[]) => unknown>

/** Starts the engine. Its code was written for a browser's worker: it gets what it asks that for. */
export function startEngine({ code, wasm }: EngineFiles): Promise<Engine> {
  return new Promise((resolve, reject) => {
    const own: { asm?: Exports } = {}
    const multiply = Object.fromEntries(
      Object.entries(MULTIPLY).map(([name, fallback]) => [
        name,
        (...args: number[]) => own.asm?.[fallback]?.(...args),
      ]),
    )
    const module = Object.assign(own, {
      print: () => {},
      printErr: () => {},
      onAbort: (why: unknown) => reject(new Error(`The engine stopped: ${why}`)),
      instantiateWasm(
        imports: WebAssembly.Imports,
        done: (instance: WebAssembly.Instance) => void,
      ) {
        WebAssembly.instantiate(readFileSync(wasm), { ...imports, wasm_gemm: multiply }).then(
          (r) => done(r.instance),
          reject,
        )
        return {}
      },
      onRuntimeInitialized: () =>
        isEngine(module) ? resolve(module) : reject(new Error('The engine has other parts')),
    })
    const scope = { location: { href: 'http://localhost/' } }
    const names = ['Module', 'self', 'location', 'importScripts', 'window', 'process', 'require']
    new Function(...names, readFileSync(code, 'utf8'))(module, scope, scope.location, () => {})
  })
}

/** Translates, with each model it was ever asked for in its memory. */
export class Translator {
  private readonly models = new Map<string, Model>()
  private readonly service: Service
  constructor(private readonly engine: Engine) {
    this.service = new engine.BlockingService({ cacheSize: 0 })
  }

  translate({ way, files, texts }: Omit<EngineTask, 'id'>): string[] {
    const { engine, service } = this
    const [first, second] = way.map((w, i) => this.model(w, files[i]))
    if (!first) return texts
    const given = new engine.VectorString()
    const options = new engine.VectorResponseOptions()
    for (const text of texts) {
      const { html, isMarked } = toHtml(text)
      given.push_back(html)
      options.push_back({ qualityScores: false, alignment: isMarked, html: isMarked })
    }
    const answers = second
      ? service.translateViaPivoting(first, second, given, options)
      : service.translate(first, given, options)
    const out = texts.map((text, i) => fromHtml(answers.get(i).getTranslatedText(), text))
    for (const used of [given, options, answers]) used.delete()
    return out
  }

  private model(way: string, files: ModelFiles | undefined): Model {
    const { engine, models } = this
    const loaded = models.get(way)
    if (loaded) return loaded
    if (!files) throw new Error(`No files for ${way}`)
    const memory = (file: string, alignment: number): Memory => {
      const bytes = readFileSync(file)
      const at = new engine.AlignedMemory(bytes.length, alignment)
      at.getByteArrayView().set(bytes)
      return at
    }
    const vocabularies = new engine.AlignedMemoryList()
    for (const v of files.vocabularies) vocabularies.push_back(memory(v, 64))
    const model = new engine.TranslationModel(
      CONFIG,
      memory(files.model, 256),
      memory(files.shortlist, 64),
      vocabularies,
      null,
    )
    models.set(way, model)
    return model
  }
}

const MARK = new RegExp(`${UNESCAPED}(?:<(/?)(\\d+)(/?)>|\\{([^{}]*)\\})`, 'g')
const encoded = (text: string): string =>
  text
    .replace(/\\([\s\S])/g, '$1')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
const decoded = (html: string): string =>
  html
    .replace(/&(lt|gt|quot|#39|#x27|nbsp|amp);/g, (e) => ENTITIES[e] ?? e)
    .replace(/[\\{<]/g, '\\$&')
const ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&nbsp;': '\u00a0',
  '&amp;': '&',
}

/**
 * A message as the engine's HTML: a numbered tag is an element, and what stays as it is (`<1/>`, `{name}`) an empty
 * one. The engine takes them out before it translates, and puts them where their words went.
 */
export function toHtml(message: string): { html: string; isMarked: boolean } {
  let html = ''
  let at = 0
  let isMarked = false
  for (const m of message.matchAll(MARK)) {
    isMarked = true
    html += encoded(message.slice(at, m.index))
    at = m.index + m[0].length
    html += m[1]
      ? '</b>'
      : m[3] || m[4] !== undefined
        ? `<img id="${encoded(m[0]).replace(/"/g, '&quot;')}">`
        : `<b id="${m[2]}">`
  }
  const rest = message.slice(at)
  return isMarked
    ? { html: html + encoded(rest), isMarked }
    : { html: message.replace(/\\([\s\S])/g, '$1'), isMarked }
}

/** What the engine gave, as a message again. */
export function fromHtml(html: string, original: string): string {
  if (!toHtml(original).isMarked) return html.replace(/[\\{<]/g, '\\$&')
  const open: string[] = []
  let out = ''
  let at = 0
  for (const m of html.matchAll(/<img id="([^"]*)"\s*\/?>|<b id="(\d+)">|<\/b>/g)) {
    out += decoded(html.slice(at, m.index))
    at = m.index + m[0].length
    if (m[1] !== undefined) out += m[1].replace(/&(\w+|#\w+);/g, (e) => ENTITIES[e] ?? e)
    else if (m[2] !== undefined) {
      open.push(m[2])
      out += `<${m[2]}>`
    } else out += `</${open.pop() ?? ''}>`
  }
  return out + decoded(html.slice(at))
}
