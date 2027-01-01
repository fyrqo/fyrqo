// Type tests of `fyrqo/i18n` (RFC 0007, RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import { type I18nConfig as ConfigI18n, fileTranslationStore } from 'fyrqo/config'
import {
  clearLocale,
  type DeferredMessage,
  type Entry,
  formatLocale,
  I18N_KEY,
  type I18nConfig,
  type I18nState,
  type LiveAfter,
  type LiveContext,
  type LiveHandle,
  type LivePagesOptions,
  type LiveTranslator,
  type LocaleInfo,
  l,
  libreTranslate,
  livePages,
  locale,
  localeRoute,
  locales,
  localesFor,
  type MessageCatalog,
  m,
  message,
  mozilla,
  navigateLocale,
  plural,
  rememberLocale,
  resolveMessage,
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
  translate,
  translationStore,
} from 'fyrqo/i18n'
import type { After, Handle } from 'fyrqo/server'
import {
  bestFit,
  type LocaleManifest,
  type LocaleRequest,
  type LocaleResolution,
  localeHandler,
  localePage,
  localeRedirect,
  type ResolveOptions,
  resolveLocale,
} from 'fyrqo/server'

// The locales, with their own names, and the current one.
expectTypeOf(locales).toEqualTypeOf<readonly LocaleInfo[]>()
expectTypeOf(localesFor).toEqualTypeOf<(href: string) => readonly LocaleInfo[]>()
expectTypeOf<LocaleInfo>().toEqualTypeOf<{
  code: string
  name: string
  dir: 'ltr' | 'rtl'
  formatLocale?: string
  pluralLocale?: string
  script?: string
}>()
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
expectTypeOf<I18nConfig['routing']>().toEqualTypeOf<NonNullable<ConfigI18n['routing']>>()
expectTypeOf<I18nState>().toExtend<{
  locale: string
  catalog: readonly (Entry | null)[] | undefined
  protocol: string
}>()
expectTypeOf<SwapHooks>().toEqualTypeOf<{
  prepare: (next: Document, url: URL) => Promise<unknown> | undefined
  apply: (next: Document) => void
}>()

// Machine translation: a provider takes a batch for one locale and returns one result per message.
expectTypeOf<TranslationProvider>().toEqualTypeOf<
  (
    batch: TranslationBatch,
    ctx: { signal: AbortSignal; platform?: unknown },
  ) => Promise<TranslationResult>
>()
expectTypeOf<TranslationBatch['messages']>().toEqualTypeOf<TranslationRequest[]>()
expectTypeOf<TranslationRequest>().toExtend<{ id: string; notes: string[]; references: string[] }>()
expectTypeOf<TranslationResult['translations']>().toEqualTypeOf<(string | string[] | null)[]>()
expectTypeOf<TranslationStore['get']>().returns.toEqualTypeOf<Promise<string | string[] | null>>()
expectTypeOf(translationStore).returns.toEqualTypeOf<Required<TranslationStore>>()
expectTypeOf(fileTranslationStore).returns.toEqualTypeOf<Required<TranslationStore>>()
expectTypeOf(translate).returns.toEqualTypeOf<Promise<string>>()
// @ts-expect-error a provider answers asynchronously
export const syncProvider: TranslationProvider = () => ({ translations: [] })

const descriptor = message('Help', 'nav')
expectTypeOf(descriptor).toEqualTypeOf<DeferredMessage>()
const offline: MessageCatalog = { locale: 'fr', messages: { Help: 'Aide' } }
expectTypeOf(resolveMessage(descriptor, offline)).toBeString()
// @ts-expect-error an already resolved string is not a descriptor
resolveMessage('literal')

expectTypeOf(message).returns.toEqualTypeOf<DeferredMessage>()
expectTypeOf<DeferredMessage>().toHaveProperty('source')
expectTypeOf<MessageCatalog>().toHaveProperty('locale')

expectTypeOf(localeRedirect).returns.toEqualTypeOf<
  (request: Request, country?: string) => Response | undefined
>()
expectTypeOf(localeHandler).returns.returns.toEqualTypeOf<Promise<Response>>()
expectTypeOf<LocaleResolution['matched']>().toEqualTypeOf<
  'url' | 'cookie' | 'country' | 'header' | 'fallback'
>()
expectTypeOf(localePage).returns.toMatchTypeOf<{
  index: boolean
  alternates: boolean
  languages: { code: string; href: string }[]
}>()
expectTypeOf(bestFit).returns.toEqualTypeOf<string | undefined>()
expectTypeOf(resolveLocale).parameters.toEqualTypeOf<[ResolveOptions, LocaleRequest]>()
expectTypeOf(resolveLocale).returns.toEqualTypeOf<LocaleResolution>()
expectTypeOf<LocaleManifest>().toMatchTypeOf<ResolveOptions>()
expectTypeOf(rememberLocale).toEqualTypeOf<(code: string) => void>()
expectTypeOf(clearLocale).toEqualTypeOf<() => void>()
expectTypeOf(navigateLocale).toEqualTypeOf<typeof setLocale>()
expectTypeOf(localeRoute).returns.toEqualTypeOf<{ id: string; path: string }>()
expectTypeOf(formatLocale).returns.toEqualTypeOf<string>()

expectTypeOf<LocaleRequest>().toMatchTypeOf<{ url: string; country?: string | null }>()
expectTypeOf<LocaleResolution>().toMatchTypeOf<{ locale: string; path: string }>()
expectTypeOf<ResolveOptions>().toMatchTypeOf<{ source: string; crossScript?: boolean }>()

// Live pages (RFC 0059): a `handle` of `src/hooks.ts`, and its translators.
expectTypeOf(livePages).toBeFunction()
const handle = livePages({ translator: mozilla(), pages: ['/news/[slug]'] })
expectTypeOf(handle).toEqualTypeOf<LiveHandle>()
expectTypeOf<LiveHandle>().toExtend<Handle>()
const after = livePages({ translator: mozilla() })
expectTypeOf(after).toEqualTypeOf<LiveAfter>()
expectTypeOf<LiveAfter>().toExtend<After>()
expectTypeOf(mozilla).parameter(0).toEqualTypeOf<{ url?: string; key?: string } | undefined>()
expectTypeOf(mozilla()).toEqualTypeOf<LiveTranslator>()
expectTypeOf(
  libreTranslate({ url: 'https://translate.example.com' }),
).toEqualTypeOf<LiveTranslator>()
expectTypeOf<LiveTranslator>().toExtend<TranslationProvider>()
expectTypeOf<LiveTranslator['tags']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<LivePagesOptions['pages']>().toEqualTypeOf<readonly string[] | undefined>()
expectTypeOf<LiveContext['platform']>().toBeUnknown()
// @ts-expect-error: which pages is never a guess, as their texts leave the app
expectTypeOf<LiveAfter>().toExtend<Handle>()
