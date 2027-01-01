import type { Spec } from '#config'
import * as d from '#config/all-defaults'
import { bool, num, str, whole } from './schema-fields.ts'

export const i18nOptions: Record<string, Spec> = {
  i18n: {
    type: 'object',
    doc: "Translation (RFC 0007): text is extracted from the code into `.po` catalogs and rendered in the request's locale. Off unless set.",
    keys: {
      source: str('The language the code is written in (BCP 47). Required.'),
      locales: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Every locale, the source included (BCP 47). Required.',
      },
      routing: {
        type: 'enum',
        values: ['prefix', 'prefix-except-source', 'domain', 'query', 'none'],
        doc: 'Where the locale lives in the address: `/es/pricing`, `/pricing` for the source and `/es/pricing` for others, a domain per locale, `?lang=es`, or nowhere (cookie and `Accept-Language`).',
        default: d.I18N_ROUTING,
      },
      domains: {
        type: 'record',
        of: { type: 'string' },
        doc: '`domain` routing: host → locale (`{ "acme.es": "es" }`).',
      },
      queryParam: str('`query` routing: the parameter naming the locale.', d.I18N_QUERY_PARAM),
      unlocalized: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Path prefixes links never localize, besides the folders that hold endpoints only (found by the build) and `/_fyrqo`.',
        default: [],
      },
      detect: {
        type: 'array',
        of: { type: 'enum', values: ['url', 'cookie', 'header', 'country'] },
        doc: 'How a request whose URL names no locale is matched, in order. A URL that names one always wins.',
        default: d.I18N_DETECT,
      },
      cookie: {
        type: 'union',
        of: [
          { type: 'enum', values: [false] },
          {
            type: 'object',
            keys: {
              name: str('Cookie name.', d.I18N_COOKIE),
              maxAge: num('Seconds the choice is kept.', d.I18N_COOKIE_MAX_AGE),
            },
          },
        ],
        doc: "The cookie that keeps the reader's choice or an opted-in country match. Set to `false` to disable writes.",
      },
      metadata: {
        type: 'record',
        doc: 'Locale overrides for the picker, writing system, number/date formatting, plural rules, Open Graph and hreflang.',
        of: {
          type: 'object',
          keys: {
            name: str('Display name.'),
            dir: { type: 'enum', values: ['ltr', 'rtl'] },
            script: str('Four-letter script code.'),
            formatLocale: str('Locale used for formatting.'),
            pluralLocale: str('Locale used for CLDR plural categories.'),
            og: str('Open Graph locale.'),
            hreflang: str('Language of an alternate link.'),
          },
        },
      },
      aliases: {
        type: 'record',
        of: { type: 'string' },
        doc: 'Browser language tag to configured locale after exact matches.',
      },
      countries: {
        type: 'record',
        of: { type: 'string' },
        doc: 'Trusted host country (two letters) to locale, used only with country in detect.',
      },
      neutralPaths: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Unprefixed paths eligible for detection with prefix-except-source routing. Exact paths, * and ** are supported.',
        default: d.I18N_NEUTRAL_PATHS,
      },
      persistCountry: bool(
        'Save a successful country match on eligible page visits.',
        d.I18N_PERSIST_COUNTRY,
      ),
      crossScript: bool('Allow automatic matching across scripts.', d.I18N_CROSS_SCRIPT),
      edge: bool('Write an optional static edge worker next to the locale manifest.', d.I18N_EDGE),
      pages: {
        type: 'record',
        doc: 'First matching neutral path rule. locales selects output languages. index and alternates control annotations independently.',
        of: {
          type: 'object',
          keys: {
            locales: { type: 'array', of: { type: 'string' } },
            index: { type: 'boolean' },
            alternates: { type: 'boolean' },
          },
        },
      },
      editor: bool('Enable the loopback-only translation editor in development.', d.I18N_EDITOR),
      pseudo: str('Target locale to preview as expanded pseudo-translations in development.'),
      ai: {
        type: 'object',
        doc: 'Optional drafting. Production builds stay offline. Use the CLI or enable background development jobs explicitly.',
        keys: {
          dev: bool(
            'Draft allowed messages in the background during development.',
            d.I18N_DEV_DRAFTS,
          ),
          requestsPerMinute: whole(
            'Shared provider requests per rolling minute.',
            d.I18N_REQUESTS_MINUTE,
            1,
          ),
          requestsPerHour: whole(
            'Shared provider requests per rolling hour.',
            d.I18N_REQUESTS_HOUR,
            1,
          ),
          requestsPerDay: whole(
            'Shared provider requests per rolling day.',
            d.I18N_REQUESTS_DAY,
            1,
          ),
          tokensPerMinute: whole('Estimated tokens per rolling minute.', d.I18N_TOKENS_MINUTE, 1),
          tokensPerDay: whole('Optional estimated tokens per rolling day.', undefined, 1),
          include: {
            type: 'array',
            of: { type: 'string' },
            doc: 'Required source file allowlist for provider requests.',
          },
          provider: {
            type: 'union',
            of: [
              { type: 'function' },
              {
                type: 'object',
                keys: {
                  command: {
                    type: 'array',
                    of: { type: 'string' },
                    doc: 'Executable and arguments. Reads a JSON batch on stdin and writes translations to stdout.',
                  },
                },
              },
              {
                type: 'object',
                keys: {
                  endpoint: str('HTTPS batch endpoint.'),
                  tokenEnv: str('Name of a private token environment variable.'),
                },
              },
              {
                type: 'object',
                keys: {
                  agent: {
                    type: 'enum',
                    values: ['claude', 'codex'],
                    doc: 'The coding agent you are signed in to on this machine.',
                  },
                  model: str('Its model. Without it the agent takes its own default.'),
                },
              },
            ],
            doc: 'Function, executable and literal arguments, HTTPS batch endpoint, or coding agent.',
          },
          store: {
            type: 'object',
            keys: {
              get: {
                type: 'function',
                doc: 'Read one staged translation by locale and catalog key.',
              },
              set: {
                type: 'function',
                doc: 'Stage a translation from an external application. The pull command only reads.',
              },
              pending: { type: 'function', doc: 'List pending keys for the requested locale.' },
              queue: {
                type: 'object',
                doc: 'Optional demand and lease operations used by translate --queued.',
                keys: {
                  request: { type: 'function', doc: 'Record demand for a known translation key.' },
                  waiting: { type: 'function', doc: 'List queued keys for a locale.' },
                  claim: { type: 'function', doc: 'Lease a queued key to a worker.' },
                  finish: { type: 'function', doc: 'Complete a claim with its lease token.' },
                },
              },
            },
            doc: 'Optional review store for i18n pull.',
          },
          batch: {
            type: 'object',
            keys: {
              maxMessages: whole('Messages per batch.', d.I18N_BATCH, 1),
              maxTokens: whole('Estimated tokens per batch.', d.I18N_BATCH_TOKENS, 1),
            },
          },
          timeoutMs: whole('Provider timeout per attempt.', d.I18N_TIMEOUT_MS, 1),
          retries: whole(
            'Retries after a provider error, and for messages whose answer was refused.',
            d.I18N_RETRIES,
            0,
          ),
          costPerMillion: {
            type: 'number',
            min: 0,
            doc: 'Optional blended price per million tokens for cost estimates.',
          },
          glossary: {
            type: 'record',
            of: { type: 'union', of: [{ type: 'string' }, { type: 'enum', values: [false] }] },
            doc: 'Whole words: `false` keeps one as it is (a draft without it is refused), a text is its translation, which `fyrqo i18n review` names where a draft has another word.',
          },
          instructions: str('Style notes sent with each batch.'),
        },
      },
      authored: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Locales written by people, never machine-translated.',
      },
      from: {
        type: 'record',
        of: { type: 'string' },
        doc: 'The language each locale is translated from (`{ "pt-BR": "pt" }`). Default: `source`.',
      },
      sourceByPath: {
        type: 'record',
        of: { type: 'string' },
        doc: 'Glob → source language, for code written in another language (`{ "src/routes/(de)/**": "de" }`).',
      },
      ship: {
        type: 'enum',
        values: ['all', 'approved'],
        doc: '`approved`: machine translations (`ai`) show the fallback until a person approves them.',
        default: d.I18N_SHIP,
      },
      fallback: {
        type: 'record',
        of: { type: 'string' },
        doc: 'Locale → the locale it falls back to (`{ "pt-BR": "pt" }`); region → language is implicit; then the source.',
      },
      missing: {
        type: 'enum',
        values: ['source', 'fallback', 'key', 'error'],
        doc: 'What an untranslated message shows: the source, the fallback chain, `[msgid]` (dev only), or a build error.',
        default: d.I18N_MISSING,
      },
      fuzzy: {
        type: 'enum',
        values: ['source', 'show'],
        doc: 'Whether `fuzzy` translations (made for an older source text) are shown.',
        default: d.I18N_FUZZY,
      },
      fuzzyMatch: num(
        'How alike an old and a new source text must be (0 to 1) for `fyrqo i18n extract` to keep the old translation, marked `fuzzy`. `1` never carries one over.',
        d.I18N_FUZZY_MATCH,
      ),
      dir: str('Where catalogs live.', d.I18N_DIR),
      format: {
        type: 'enum',
        values: ['po', 'json'],
        doc: 'Catalog file format.',
        default: d.I18N_FORMAT,
      },
      attributes: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Attributes to extract besides the built-in list.',
      },
      manifests: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Custom Elements Manifest paths. They say of each tag which attributes are text (`translatable: true`) and which are links (`href`, `action` and `formaction`, or `link: true`).',
      },
      protect: {
        type: 'function',
        doc: 'Build-only token extractor. Each translation must preserve these strings and their counts.',
      },
      content: {
        type: 'array',
        of: {
          type: 'object',
          keys: {
            include: str('Project-relative document glob.'),
            fields: { type: 'array', of: { type: 'string' } },
            routes: {
              type: 'array',
              of: { type: 'string' },
              doc: 'Neutral page patterns that use these fields.',
            },
            extract: { type: 'function' },
          },
        },
        doc: 'Text fields to extract from JSON and Markdown, or from a build-only extractor.',
      },
      scripts: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Globs enabling TS and JS source extraction and the script heuristic in render functions.',
      },
      translatePaths: bool(
        'Collect literal page segments as `route` messages. Accept either URL and generate translated links for prefix and domain routing.',
        d.I18N_TRANSLATE_PATHS,
      ),
      switch: {
        type: 'enum',
        values: ['swap', 'reload'],
        doc: '`setLocale()`: swap the page in place, or load it.',
        default: d.I18N_SWITCH,
      },
      site: str(
        "Absolute origin for alternate, canonical and sitemap URLs (`https://acme.dev`), and in the `url` of a prerendered page. Default: `app.site`, else the request's; prerendered pages without either get root-relative links.",
      ),
      crawlers: {
        type: 'array',
        of: { type: 'string' },
        doc: 'User agents never redirected by `Accept-Language`, as parts of the `User-Agent` (any case): crawlers index every locale from its own URL. Replaces the built-in list. A client that sends no `Accept-Language` is never redirected either way.',
        default: d.I18N_CRAWLERS,
      },
      redirectStatus: num(
        'Status of the redirect from `/` (or an unprefixed page with `prefix` routing) to the detected locale: `301`, `302`, `303`, `307` or `308`.',
        d.I18N_REDIRECT_STATUS,
      ),
    },
  },
}
