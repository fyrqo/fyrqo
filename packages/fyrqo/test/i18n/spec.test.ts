import { describe, expect, test } from 'bun:test'
import vectors from '../../spec/fixtures/i18n.json'
import { parts, plain } from '../../src/i18n/message.ts'
import {
  linkOptions,
  localizeHref,
  type ResolveOptions,
  resolveLocale,
  staticPages,
} from '../../src/i18n/resolve.ts'

// The same vectors run against the Rust runtime (crates/fyrqo/tests/i18n_spec.rs).
describe('locale resolution (spec vectors)', () => {
  for (const c of vectors.resolve)
    test(c.name, () => {
      expect(resolveLocale(c.options as ResolveOptions, c.request)).toEqual(c.expect as never)
    })
})

describe('links (spec vectors)', () => {
  for (const c of vectors.links)
    test(c.name, () => {
      const o = linkOptions(c.options as ResolveOptions)
      expect(localizeHref(o, c.href, c.target, c.current, c.protocol)).toBe(c.expect)
    })
})

describe('static files per locale (spec vectors)', () => {
  for (const c of vectors.static)
    test(c.name, () => {
      expect(staticPages(c.options as ResolveOptions, c.path)).toEqual(c.expect as never)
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
