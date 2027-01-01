/**
 * Defaults for translation (`i18n` in the config, `fyrqo/i18n`; RFC 0007). Imported directly
 * (`#config/defaults-<area>`), not re-exported.
 */

// Translation (`i18n` in the config, `fyrqo/i18n`; RFC 0007). Off unless `i18n` is set.
/** Where the locale lives in the URL: `prefix`, `prefix-except-source`, `domain`, `query` or `none`. */
export const I18N_ROUTING = 'prefix-except-source' as const
/** `query` routing: the parameter that names the locale (`?lang=es`). */
export const I18N_QUERY_PARAM = 'lang'
/** How a request whose URL names no locale is matched, in order. A URL that names one always wins. */
export const I18N_DETECT = ['url', 'cookie', 'header']
/** With prefix-except-source, all other unprefixed paths explicitly name the source language. */
export const I18N_NEUTRAL_PATHS = ['/']
/** Automatically save a successful country match on a document visit. */
export const I18N_PERSIST_COUNTRY = false
/** The cookie that keeps the reader's explicit choice (strictly functional: set by `setLocale` or `rememberLocale`). */
export const I18N_COOKIE = 'fyrqo-locale'
/** Seconds the locale cookie is kept: one year. */
export const I18N_COOKIE_MAX_AGE = 31_536_000
/** `'all'` ships machine translations (`ai` entries); `'approved'` only human and approved ones. */
export const I18N_SHIP = 'all' as const
/** An untranslated message: `'source'`, `'fallback'` (the fallback chain), `'key'` (dev: `[msgid]`) or `'error'`. */
export const I18N_MISSING = 'source' as const
/** A `fuzzy` entry (its source changed): shown as the source (`'source'`) or as it is (`'show'`). */
export const I18N_FUZZY = 'source' as const
/** The catalog folder, relative to the project root. */
export const I18N_DIR = 'src/locales'
/** Catalog format: gettext `po` or `json`. */
export const I18N_FORMAT = 'po' as const
/** Translated route segments (`/es/precios`). */
export const I18N_TRANSLATE_PATHS = false
/** `setLocale`: swap the page in place (`'swap'`) or load it fully (`'reload'`). */
export const I18N_SWITCH = 'swap' as const
/** A changed message keeps its old translation (as `fuzzy`) when the texts are at least this similar (Levenshtein ratio). */
export const I18N_FUZZY_MATCH = 0.6
/** Deterministic work ceilings per catalog, for optional rename suggestions only. */
export const I18N_FUZZY_PAIRS = 16_384
export const I18N_FUZZY_CELLS = 4_000_000
/** Width `.po` lines are wrapped at, as gettext's own tools do. */
export const I18N_PO_WIDTH = 79
/** How many texts without a catalog entry a running server names: more would fill the log. */
export const I18N_REPORTS = 50
/** Languages written right to left, for runtimes without `Intl.Locale#getTextInfo`. */
export const I18N_RTL = [
  'ar',
  'arc',
  'ckb',
  'dv',
  'fa',
  'ha-Arab',
  'he',
  'khw',
  'ks',
  'pnb',
  'ps',
  'sd',
  'syr',
  'ug',
  'ur',
  'yi',
]
/** User agents never redirected by `Accept-Language` (lowercase substrings): crawlers index every locale from its URL. */
export const I18N_CRAWLERS = [
  'bot',
  'crawl',
  'spider',
  'slurp',
  'facebookexternalhit',
  'embedly',
  'lighthouse',
  'preview',
]
/**
 * Links to these paths, and to files (a last segment with an extension), keep their URL in every locale: Fyrqo's
 * own prefix (the realtime channels, the health check). Build files are files, so they need no entry wherever
 * `assetsPrefix` puts them. The app's API folders are found by the build (`I18nOptions.unlocalized`), never assumed.
 */
export const I18N_UNLOCALIZED = ['/_fyrqo']
/** Status of the redirect from `/` (or an unprefixed page with `prefix` routing) to the detected locale. */
export const I18N_REDIRECT_STATUS = 302

/** Local translation editor, pseudo-locale preview and background drafting are opt-in. */
export const I18N_EDITOR = false
export const I18N_DEV_DRAFTS = false
/** Maximum size of one local editor submission. */
export const I18N_EDIT_BYTES = 65_536
/** Per-call byte limit for an explicit, dynamic translation. */
export const I18N_DYNAMIC_BYTES = 4096
/** Number of draft requests allowed per rolling window, shared by the CLI and dev server. */
export const I18N_REQUESTS_MINUTE = 10
export const I18N_REQUESTS_HOUR = 300
export const I18N_REQUESTS_DAY = 1000
/** Estimated input and output tokens allowed in one minute. */
export const I18N_TOKENS_MINUTE = 100_000
/** Maximum time a missing translation can be held by one background worker. */
export const I18N_LEASE_MS = 120_000
/** Optional drafting. Batches run one at a time. */
export const I18N_BATCH = 40
/** Estimated input and output tokens per translation batch. */
export const I18N_BATCH_TOKENS = 4000
/** Per-attempt timeout of a draft provider. */
export const I18N_TIMEOUT_MS = 60000
/** The same for a coding agent, which thinks before it answers. */
export const I18N_AGENT_TIMEOUT_MS = 300_000
/** Retry a transient translation provider failure this many times. */
export const I18N_RETRIES = 4

/** A visitor's language preference should keep its writing system. */
export const I18N_CROSS_SCRIPT = false
/** Emit an optional neutral-path worker alongside the build's locale manifest. */
export const I18N_EDGE = false

/** Minimum shipped percentage in a catalog check. */
export const I18N_MIN_COVERAGE = 100
/** Initial and longest wait between translation provider attempts. */
export const I18N_RETRY_DELAY_MS = 250
export const I18N_RETRY_MAX_MS = 8000

// Translation of finished pages (`livePages`; RFC 0059).
/** How alike the words of an element and those in the translated sentence are at least, for the element to go there. */
export const I18N_MARK_MATCH = 0.6
/** Texts and characters in one request to a translator: what is done by then is kept. */
export const I18N_LIVE_MESSAGES = 50
export const I18N_LIVE_BYTES = 20_000
/** Seconds one request may take for the translation of a page before another one may try. */
export const I18N_LIVE_LEASE = 120
/** Seconds without a new attempt after a failure, twice as long after each, and the longest. */
export const I18N_LIVE_RETRY = 60
export const I18N_LIVE_RETRY_MAX = 3600
/** Seconds failures are counted for. */
export const I18N_LIVE_FAILURES = 86_400
/** Milliseconds after which a long page's first part is kept: a host may end work that goes on after the answer. */
export const I18N_LIVE_SAVE_MS = 5000
/** Seconds the translations of a page's earlier version stay: it may come back, and another page may have them too. */
export const I18N_LIVE_EARLIER = 604_800
/** The variables that name a translation service and its key. */
export const I18N_MOZILLA_URL = 'MOZILLA_URL'
export const I18N_MOZILLA_KEY = 'MOZILLA_KEY'
export const I18N_LIBRE_URL = 'LIBRETRANSLATE_URL'
export const I18N_LIBRE_KEY = 'LIBRETRANSLATE_KEY'
