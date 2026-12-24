import { describe, expect, test } from 'bun:test'
import { runInScope } from '#core'
import type { I18nOptions } from '#spec'
import vectors from '../../spec/fixtures/i18n.json'
import { builtAddress } from '../../src/config/paths.ts'
import { I18N_KEY, l, localeRoute, plural } from '../../src/i18n/index.ts'
import { parts, plain } from '../../src/i18n/message.ts'
import {
  linkOptions,
  localizeHref,
  pageAt,
  type ResolveOptions,
  resolveLocale,
  staticPages,
} from '../../src/i18n/resolve.ts'
import { seoTags } from '../../src/server/i18n.ts'

/** Runs `fn` as a page of `locale` renders it. */
const onPage = <T>(options: unknown, locale: string, fn: () => T): T => {
  const links = linkOptions(options as ResolveOptions)
  const page = { locale, catalog: undefined, protocol: 'https:', links }
  return runInScope({ data: new Map<unknown, unknown>([[I18N_KEY, page]]) }, fn)
}

// The same vectors run against the Rust runtime (crates/fyrqo/tests/i18n_spec.rs).
describe('locale resolution (spec vectors)', () => {
  for (const c of vectors.resolve)
    test(c.name, () => {
      expect(resolveLocale(c.options as ResolveOptions, c.request)).toEqual(c.expect as never)
    })
})

describe('localeRoute names the path the router matches (spec vectors)', () => {
  // The addresses that are answered as they are: no redirect, no 404, nothing taken from the visitor's settings.
  for (const c of vectors.resolve) {
    if (c.expect.matched !== 'url' || 'redirect' in c.expect || 'notFound' in c.expect) continue
    test(c.name, () => {
      // The page's own language is the source: the address alone names another.
      const { id } = onPage(c.options, c.options.source, () => localeRoute(c.request.url))
      expect(id).toBe(c.expect.path.replace(/\/$/, '') || '/')
    })
  }
})

describe('links (spec vectors)', () => {
  for (const c of vectors.links)
    test(c.name, () => {
      const o = linkOptions(c.options as ResolveOptions)
      expect(localizeHref(o, c.href, c.target, c.current, c.protocol)).toBe(c.expect)
    })
})

describe('a link that names its language (spec vectors)', () => {
  for (const c of vectors.named)
    test(c.name, () => {
      expect(onPage(c.options, c.locale, () => l(c.href, c.hreflang))).toBe(c.expect)
    })
})

describe('the links of the head (spec vectors)', () => {
  for (const c of vectors.head)
    test(c.name, () => {
      const { locale, path, search } = c
      const page = {
        locale,
        path,
        search,
        origin: null,
        protocol: 'https:',
        slashes: 'never' as const,
      }
      expect(seoTags(c.options as unknown as I18nOptions, page, false)).toBe(c.expect)
    })
})

describe('static files per locale (spec vectors)', () => {
  for (const c of vectors.static)
    test(c.name, () => {
      expect(staticPages(c.options as ResolveOptions, c.path)).toEqual(c.expect as never)
    })
})

describe('the page a file is, by its address (spec vectors)', () => {
  for (const c of vectors.pages)
    test(c.name, () => {
      expect(pageAt(c.options as ResolveOptions, c.address)).toEqual(c.expect)
    })
  test('every file of `static` is the page it was written for', () => {
    for (const c of vectors.static)
      for (const { file } of c.expect) {
        const address = builtAddress(`/${file}`).replace(/\.html$/, '')
        const page = pageAt(c.options as ResolveOptions, address === '/index' ? '/' : address)
        expect([file, page.path]).toEqual([file, c.path])
      }
  })
})

describe('messages (spec vectors)', () => {
  for (const c of vectors.messages)
    test(c.name, () => {
      const slots = 'slots' in c ? (c.slots as Record<string, unknown>) : undefined
      const count = 'count' in c ? (c.count as string) : undefined
      expect(plain(parts(c.message, slots, undefined, count))).toBe(c.expect)
    })
})

describe('plural() calls (spec vectors)', () => {
  for (const c of vectors.plurals)
    test(c.name, () => {
      const slots = 'slots' in c ? { ...c.slots } : undefined
      expect(plural(c.n, c.forms, c.id ?? undefined, '', slots)).toBe(c.expect)
    })
})
