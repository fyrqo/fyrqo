/** Types shared with optional, explicitly invoked catalog drafting tools. */
/** One message to translate, with the context a model is given. */
export interface TranslationRequest {
  /** `msgctxt` and `msgid`, as in the catalog. */
  context?: string
  id: string
  /** `msgid_plural`, for plurals. */
  plural?: string
  /** Translator notes (`#.`) and the element it is rendered in (`button`, `h1`, `alt`). */
  notes: string[]
  /** Empty in provider requests. Source locations stay in the local review report. */
  references: string[]
}

/** A batch for one locale, translated from `from` (the source, or the locale's `from`). */
export interface TranslationBatch {
  locale: string
  from: string
  messages: TranslationRequest[]
  /** CLDR order required for plural results. */
  categories?: string[]
  /** Project glossary and instructions, when configured. */
  glossary?: Record<string, string | false>
  instructions?: string
}

/** What a provider returns: one translation per message, plural forms by CLDR category order. */
export interface TranslationResult {
  translations: (string | string[] | null)[]
  /** Optional provider-reported token counts. The CLI limits batches by estimate. */
  usage?: { input: number; output: number }
}

/** Function provider for an explicit CLI job. The command and HTTPS adapters use the same batch format. */
export type TranslationProvider = (
  batch: TranslationBatch,
  ctx: { signal: AbortSignal },
) => Promise<TranslationResult>

/** Optional staging store for `fyrqo i18n pull`. No automatic runtime translation runs. */
export interface TranslationStore {
  get(locale: string, key: string): Promise<string | string[] | null>
  set(locale: string, key: string, value: string | string[]): Promise<void>
  /** Message keys waiting for a worker, oldest first. */
  pending(locale: string): Promise<string[]>
}
