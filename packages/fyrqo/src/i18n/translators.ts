/** Translators for `livePages` and `i18n.ai.provider`: services of your own, reached by address and key. */
import {
  I18N_LIBRE_KEY,
  I18N_LIBRE_URL,
  I18N_MOZILLA_KEY,
  I18N_MOZILLA_URL,
} from '#config/defaults-i18n'
import { readEnv } from '#config/env'
import { isRecord } from '#config/guards'
import type { TranslationBatch, TranslationResult } from './ai.ts'
import type { LiveTranslator } from './live.ts'

export interface ServiceOptions {
  /** The address of the service. Without it the variable `<NAME>_URL` says it. */
  url?: string
  /** The key it asks for. Without it the variable `<NAME>_KEY` says it. */
  key?: string
}

type Names = { readonly url: string; readonly key: string }

/** A variable of the Worker, else of the process. */
function variable(platform: unknown, name: string): string | undefined {
  const env = isRecord(platform) && isRecord(platform.env) ? platform.env : undefined
  const value = env?.[name] ?? readEnv(name)
  return typeof value === 'string' && value ? value : undefined
}

/** A host on this machine or in its own network: only there texts and key may go without TLS. */
const isNear = (host: string): boolean =>
  // An address of IPv6 stands in brackets: this machine, or a private or link-local one.
  (host.startsWith('[') ? /^\[(?:::1\]|f[cd]|fe80:)/.test(host) : !host.includes('.')) ||
  /^(?:127|10)\.[\d.]+$|^192\.168\.[\d.]+$|^172\.(?:1[6-9]|2\d|3[01])\.[\d.]+$|\.(?:internal|local|localhost)$/.test(
    host,
  )

async function ask(
  { url, key }: ServiceOptions,
  names: Names,
  path: string,
  body: (key: string | undefined) => unknown,
  { signal, platform }: { signal: AbortSignal; platform?: unknown },
): Promise<unknown> {
  const base = url ?? variable(platform, names.url)
  if (!base) throw new Error(`[fyrqo] Set ${names.url} to the address of the translation service`)
  const address = new URL(path, base.endsWith('/') ? base : `${base}/`)
  if (address.protocol !== 'https:' && !isNear(address.hostname))
    throw new Error(`[fyrqo] ${names.url} needs https: texts and the key would go unprotected`)
  const secret = key ?? variable(platform, names.key)
  const response = await fetch(address, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(secret ? { authorization: `Bearer ${secret}` } : {}),
    },
    body: JSON.stringify(body(secret)),
    // Workers know no `error`. An answer that leads elsewhere is not `ok`, so the key goes nowhere else.
    redirect: 'manual',
    signal,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`[fyrqo] The translation service answered ${response.status}`)
  }
  return response.json()
}

/** Has the texts of a batch translated. These services know no plural forms: such a message stays for somebody else. */
async function eachText(
  { messages }: TranslationBatch,
  translate: (texts: string[]) => Promise<(string | null)[]>,
): Promise<TranslationResult> {
  const plain = messages.filter((m) => m.plural === undefined)
  const given = plain.length ? await translate(plain.map((m) => m.id)) : []
  if (given.length !== plain.length)
    throw new Error('[fyrqo] The translation service gave another number of texts')
  let next = 0
  return {
    translations: messages.map((m) => (m.plural === undefined ? (given[next++] ?? null) : null)),
  }
}
const isTexts = (value: unknown): value is (string | null)[] =>
  Array.isArray(value) && value.every((t) => t === null || typeof t === 'string')

/** Mozilla's translation models on a server of your own, started with `fyrqo translator`. */
export function mozilla(options: ServiceOptions = {}): LiveTranslator {
  return Object.assign(
    (batch: TranslationBatch, ctx: { signal: AbortSignal; platform?: unknown }) =>
      eachText(batch, async (texts) => {
        const body = { from: batch.from, to: batch.locale, texts }
        const answer = await ask(
          options,
          { url: I18N_MOZILLA_URL, key: I18N_MOZILLA_KEY },
          'translate',
          () => body,
          ctx,
        )
        if (!isRecord(answer) || !isTexts(answer.texts))
          throw new Error('[fyrqo] The translation service gave no texts')
        return answer.texts
      }),
    { tags: true },
  )
}

/** A LibreTranslate server. */
export function libreTranslate(options: ServiceOptions = {}): LiveTranslator {
  return (batch, ctx) =>
    eachText(batch, async (q) => {
      const body = (key: string | undefined) => ({
        q,
        source: batch.from,
        target: batch.locale,
        format: 'text',
        ...(key ? { api_key: key } : {}),
      })
      const answer = await ask(
        options,
        { url: I18N_LIBRE_URL, key: I18N_LIBRE_KEY },
        'translate',
        body,
        ctx,
      )
      if (!isRecord(answer) || !isTexts(answer.translatedText))
        throw new Error('[fyrqo] The translation service gave no texts')
      return answer.translatedText
    })
}
