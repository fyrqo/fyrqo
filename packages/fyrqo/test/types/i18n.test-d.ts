// Type tests of `fyrqo/i18n` (RFC 0007, RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type * as config from 'fyrqo/config'
import {
  type Entry,
  I18N_KEY,
  type I18nConfig,
  type I18nState,
  type LocaleInfo,
  l,
  locale,
  locales,
  m,
  plural,
  type SwapHooks,
  select,
  setLocale,
  type Tag,
  type TranslationBatch,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationResult,
  type TranslationStore,
  t,
} from 'fyrqo/i18n'

// The locales, with their own names, and the current one.
expectTypeOf(locales).toEqualTypeOf<readonly LocaleInfo[]>()
expectTypeOf<LocaleInfo>().toEqualTypeOf<{ code: string; name: string; dir: 'ltr' | 'rtl' }>()
expectTypeOf(locale).toEqualTypeOf<() => string>()
expectTypeOf(setLocale).toEqualTypeOf<(code: string) => Promise<void>>()

// plural and select: the `other` form is required.
expectTypeOf(plural(2, { one: '# item', other: '# items' })).toBeString()
// @ts-expect-error a plural needs its `other` form
plural(2, { one: '# item' })
expectTypeOf(plural).parameter(2).toEqualTypeOf<number | undefined>()
expectTypeOf(select('x', { a: 'A', other: 'B' })).toBeString()
// @ts-expect-error a choice needs its `other` form
select('x', { a: 'A' })

// The compiled calls: m (children), t (strings), l (links).
expectTypeOf(m).toEqualTypeOf<
  (id: number, src: string, slots?: Record<string, unknown>, tags?: Tag[]) => unknown[]
>()
expectTypeOf(t).toEqualTypeOf<
  (id: number, src: string, slots?: Record<string, unknown>) => string
>()
expectTypeOf(l).toEqualTypeOf<(href: unknown, target?: unknown) => unknown>()
expectTypeOf<Tag>().toEqualTypeOf<(children?: unknown[]) => unknown>()
expectTypeOf<Entry>().toEqualTypeOf<string | string[]>()

// What the build defines and what the server keeps per request.
expectTypeOf(I18N_KEY).toBeSymbol()
expectTypeOf<I18nConfig>().toExtend<{ source: string; locales: LocaleInfo[] }>()
expectTypeOf<I18nConfig['routing']>().toEqualTypeOf<NonNullable<config.I18nConfig['routing']>>()
expectTypeOf<I18nState>().toExtend<{
  locale: string
  catalog: readonly (Entry | null)[] | undefined
  protocol: string
}>()
expectTypeOf<SwapHooks>().toEqualTypeOf<{
  prepare: (next: Document) => Promise<unknown> | undefined
  apply: (next: Document) => void
}>()

// Machine translation: a provider takes a batch for one locale and returns one result per message.
expectTypeOf<TranslationProvider>().toEqualTypeOf<
  (batch: TranslationBatch, ctx: { signal: AbortSignal }) => Promise<TranslationResult>
>()
expectTypeOf<TranslationBatch['messages']>().toEqualTypeOf<TranslationRequest[]>()
expectTypeOf<TranslationRequest>().toExtend<{ id: string; notes: string[]; references: string[] }>()
expectTypeOf<TranslationResult['translations']>().toEqualTypeOf<(string | string[] | null)[]>()
expectTypeOf<TranslationStore['get']>().returns.toEqualTypeOf<Promise<string | string[] | null>>()
// @ts-expect-error a provider answers asynchronously
export const syncProvider: TranslationProvider = () => ({ translations: [] })
