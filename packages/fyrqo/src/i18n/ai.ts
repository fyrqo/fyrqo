/**
 * Extension points for machine translation (RFC 0007 §8, Phase 2). Types only: nothing here runs
 * yet, and no build or request ever calls a model. They fix the shapes the queue, the providers
 * and the runtime store will use, so catalogs written now carry everything they need.
 */

/** One message to translate, with the context a model is given. */
export interface TranslationRequest {
  /** `msgctxt` and `msgid`, as in the catalog. */
  context?: string
  id: string
  /** `msgid_plural`, for plurals. */
  plural?: string
  /** Translator notes (`#.`) and the element it is rendered in (`button`, `h1`, `alt`). */
  notes: string[]
  /** `file:line` references. */
  references: string[]
}

/** A batch for one locale, translated from `from` (the source, or the locale's `from`). */
export interface TranslationBatch {
  locale: string
  from: string
  messages: TranslationRequest[]
  /** `glossary.json` and `instructions.md`, when present. */
  glossary?: Record<string, string | false>
  instructions?: string
}

/** What a provider returns: one translation per message, plural forms by CLDR category order. */
export interface TranslationResult {
  translations: (string | string[] | null)[]
  /** Tokens the provider reported, for the usage ledger. */
  usage?: { input: number; output: number }
}

/** A provider: `openai-compatible`, `gemini`, `anthropic`, `command`, or a function in the config. */
export type TranslationProvider = (
  batch: TranslationBatch,
  ctx: { signal: AbortSignal },
) => Promise<TranslationResult>

/** Where translations made at runtime are kept until `fyrqo i18n pull` merges them (`ctx.kv` by default). */
export interface TranslationStore {
  get(locale: string, key: string): Promise<string | string[] | null>
  set(locale: string, key: string, value: string | string[]): Promise<void>
  /** Message keys waiting for a worker, oldest first. */
  pending(locale: string): Promise<string[]>
}
