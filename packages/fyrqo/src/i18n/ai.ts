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

/** Function provider for a translation job. The command and HTTPS adapters use the same batch format. */
export type TranslationProvider = (
  batch: TranslationBatch,
  ctx: {
    signal: AbortSignal
    /** The host's platform of the request (`env` on Workers), for a translator of live pages. */
    platform?: unknown
  },
) => Promise<TranslationResult>

/** A staging store for `fyrqo i18n pull`. An optional queue lets a background worker claim missing keys. */
export interface TranslationStore {
  get(locale: string, key: string): Promise<string | string[] | null>
  set(locale: string, key: string, value: string | string[]): Promise<void>
  /** Staged message keys available to `fyrqo i18n pull`. */
  pending(locale: string): Promise<string[]>
  queue?: {
    /** Record demand for a known key. This never contacts a provider. */
    request(locale: string, key: string): Promise<void>
    /** Eligible keys in demand order. */
    waiting(locale: string): Promise<string[]>
    /** Claim all keys or none. */
    claim(locale: string, keys: string[]): Promise<string | null>
    /** Commit only if this worker still holds the lease. An empty list releases all keys. */
    finish(
      locale: string,
      lease: string,
      results: { key: string; value: string | string[] }[],
    ): Promise<boolean>
  }
}
