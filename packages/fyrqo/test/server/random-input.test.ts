/**
 * What reads a visitor's input, given random input: it must keep its promise for any, and not only for the examples
 * of the other tests. A failure prints the smallest input that shows it, and the seed that repeats the run.
 */
import { describe, expect, test } from 'bun:test'
import * as fc from 'fast-check'
import { parseRange } from '../../src/config/download.ts'
import { isCookieName, negotiate, noneMatch, parseCookies } from '../../src/config/http.ts'
import { normalizedPath } from '../../src/config/paths.ts'
import { pathMatches } from '../../src/config/selection.ts'
import { base64url, escapeHtml, scriptJson, unbase64url } from '../../src/config/text.ts'
import { parseTraceparent } from '../../src/config/trace.ts'
import { parseFrame } from '../../src/realtime/protocol.ts'
import { decodeRelay, encodeRelay } from '../../src/realtime/relay.ts'
import { buildPath, createMatcher } from '../../src/router/match.ts'
import { children, read } from '../../src/serve/der.ts'
import { readForwarded } from '../../src/serve/proxy.ts'
import { parseProxyHeader } from '../../src/serve/proxy-protocol.ts'
import { cookieNamed, serializeCookie } from '../../src/server/cookies.ts'

/** `FYRQO_RANDOM_RUNS=200000 bun test …` searches longer. */
const RUNS = { numRuns: Number(process.env.FYRQO_RANDOM_RUNS ?? 2000) }

/** Text that is mostly made of the pieces that mean something in it, with any other text between. */
const made = (...pieces: string[]): fc.Arbitrary<string> =>
  fc
    .array(
      fc.oneof(
        { weight: 3, arbitrary: fc.constantFrom(...pieces) },
        fc.string({ unit: 'binary', maxLength: 4 }),
      ),
      { maxLength: 24 },
    )
    .map((parts) => parts.join(''))

/** Text without a lone half of a surrogate pair: what an address and a header can hold. */
const text = fc.string({ unit: 'grapheme', maxLength: 20 })
const cookieName = fc.stringMatching(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,12}$/)

describe('cookies', () => {
  test('a value comes back as it was set, whatever else the browser sends', async () => {
    await fc.assert(
      fc.property(cookieName, text, made(';', '=', '"', '%', ' '), (name, value, other) => {
        const [pair = ''] = serializeCookie(name, value).split(';')
        expect(cookieNamed(pair, name)).toBe(value)
        // The first of two with one name wins.
        expect(cookieNamed(`${pair}; ${other}`, name)).toBe(value)
      }),
      RUNS,
    )
  })

  test('a name without a cookie has no value', async () => {
    const names = fc.constantFrom(
      'toString',
      'constructor',
      '__proto__',
      'hasOwnProperty',
      'valueOf',
    )
    await fc.assert(
      fc.property(names, (name) => {
        expect(cookieNamed(`other=${name}`, name)).toBeUndefined()
      }),
    )
  })

  test('any header gives names that are names and texts as values', async () => {
    await fc.assert(
      fc.property(made(';', '=', '"', '%', '%E0', '__proto__', 'a', ' ', '\t'), (header) => {
        for (const [name, value] of Object.entries(parseCookies(header))) {
          expect(isCookieName(name)).toBe(true)
          expect(typeof value).toBe('string')
        }
      }),
      RUNS,
    )
  })
})

describe('text in a page', () => {
  const html = made(
    '<',
    '>',
    '"',
    "'",
    '&',
    '&lt;',
    '</script',
    '<!--',
    '-->',
    '<script>',
    '\u2028',
  )

  test('stays text: a parser reads back what was written, in content and in an attribute', async () => {
    await fc.assert(
      fc.asyncProperty(
        html.map((s) => s.replace(/[\0\r]/g, '')),
        async (value) => {
          const seen: string[] = []
          const tags: string[] = []
          await new HTMLRewriter()
            .on('*', {
              element(el) {
                tags.push(el.tagName)
                seen.push(el.getAttribute('title') ?? '')
              },
            })
            .transform(
              new Response(`<p title="${escapeHtml(value)}">${escapeHtml(value)}</p><i></i>`),
            )
            .text()
          expect(tags).toEqual(['p', 'i'])
          expect(seen[0]?.replace(/&(amp|lt|gt|quot|#39);/g, (e) => CHARS[e] ?? e)).toBe(value)
        },
      ),
      { numRuns: 500 },
    )
  })

  test('data in a script cannot end it, and reads back the same', async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), html, (value, nasty) => {
        const code = scriptJson({ value, nasty })
        expect(code).not.toMatch(/<\/|<!--|<script|[\u2028\u2029]/i)
        expect(JSON.parse(code)).toEqual(JSON.parse(JSON.stringify({ value, nasty })))
      }),
      RUNS,
    )
  })
})
const CHARS: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
}

describe('addresses', () => {
  const path = made(
    '/',
    '//',
    '.',
    '..',
    '%2F',
    '%2f',
    '%5C',
    '%25',
    '%',
    '%E0',
    '\\',
    'admin',
    'a',
    '%61',
    '*',
  )

  test('a path has one normal form, which decodes to the same text', async () => {
    await fc.assert(
      fc.property(path, (p) => {
        let decoded: string
        try {
          decoded = decodeURIComponent(p)
        } catch {
          // An escape that is none: the server answers 400.
          return
        }
        const normal = normalizedPath(p)
        expect(normalizedPath(normal)).toBe(normal)
        expect(decodeURIComponent(normal)).toBe(decoded)
      }),
      RUNS,
    )
  })

  test('a rule for a folder holds for each spelling of a path in it', async () => {
    /** The same text with some of its characters escaped. */
    const spelled = (s: string, which: readonly boolean[]): string =>
      [...s].map((c, i) => (which[i] ? `%${c.charCodeAt(0).toString(16)}` : c)).join('')
    await fc.assert(
      fc.property(fc.array(fc.boolean(), { maxLength: 9 }), path, (which, rest) => {
        const below = rest.replace(/^[^/]*/, '').replace(/\.\./g, '')
        expect(pathMatches('/admin', `/${spelled('admin', which)}${below}`)).toBe(true)
      }),
      RUNS,
    )
  })

  test('a param comes back as it was put into the address', async () => {
    const match = createMatcher(
      ['/blog/[slug]', '/docs/[...path]'].map((pattern) => ({ id: pattern, pattern, layouts: [] })),
    )
    const value = text.filter((s) => s !== '')
    await fc.assert(
      fc.property(
        value,
        fc.array(
          value.filter((s) => !s.includes('/')),
          { minLength: 1, maxLength: 5 },
        ),
        (slug, parts) => {
          expect(match(buildPath('/blog/[slug]', { slug }))?.params).toEqual({ slug })
          const rest = parts.join('/')
          expect(match(buildPath('/docs/[...path]', { path: rest }))?.params).toEqual({
            path: rest,
          })
        },
      ),
      RUNS,
    )
  })
})

describe('headers', () => {
  test('a range is inside the file, or there is none', async () => {
    await fc.assert(
      fc.property(
        made('bytes=', '-', '0', '1', '99', ',', ' ', '9'.repeat(30)),
        fc.nat(200),
        (header, size) => {
          const range = parseRange(header, size)
          if (range === null || range === 'invalid') return
          expect(Number.isInteger(range.start) && Number.isInteger(range.end)).toBe(true)
          expect(range.start).toBeGreaterThanOrEqual(0)
          expect(range.end).toBeGreaterThanOrEqual(range.start)
          expect(range.end).toBeLessThan(size)
        },
      ),
      RUNS,
    )
  })

  test('the type that is chosen is one that was offered and not refused', async () => {
    const offered = ['application/json', 'text/html', 'image/avif']
    await fc.assert(
      fc.property(
        made(...offered, 'text/*', '*/*', ';q=', '0', '0.5', '1', ',', ';', ' '),
        (accept) => {
          const at = negotiate(accept, offered)
          expect(at === -1 || at in offered).toBe(true)
          const type = offered[at]
          if (type) expect(negotiate(`${type};q=0`, [type])).toBe(-1)
        },
      ),
      RUNS,
    )
  })

  test('a tag matches itself in any list', async () => {
    const tag = fc.stringMatching(/^[!#-+\--~]{1,16}$/).map((s) => `"${s}"`)
    await fc.assert(
      fc.property(tag, fc.array(tag, { maxLength: 4 }), fc.boolean(), (own, others, weak) => {
        const list = [...others, weak ? `W/${own}` : own].join(', ')
        expect(noneMatch(list, own)).toBe(true)
        expect(noneMatch(others.join(', '), own)).toBe(others.includes(own))
      }),
      RUNS,
    )
  })

  test('a trace that is taken over has ids of the right form', async () => {
    await fc.assert(
      fc.property(
        made('00', '-', 'a'.repeat(32), 'b'.repeat(16), '01', '0'.repeat(32), 'ff'),
        (header) => {
          const trace = parseTraceparent(header)
          if (!trace) return
          expect(trace.traceId).toMatch(/^(?!0+$)[0-9a-f]{32}$/)
          expect(trace.parentId).toMatch(/^(?!0+$)[0-9a-f]{16}$/)
        },
      ),
      RUNS,
    )
  })

  test('what a client adds in front does not move the address a trusted proxy gave', async () => {
    const forged = fc.array(
      made('1.2.3.4', '"', '[', ']', ':', 'for=', ';', ' ').map((s) =>
        s.replace(/[^\x20-\x7e]/g, ''),
      ),
      { maxLength: 4 },
    )
    await fc.assert(
      fc.property(forged, (own) => {
        const headers = new Headers({ 'x-forwarded-for': [...own, '203.0.113.7'].join(',') })
        expect(readForwarded(headers, 1).for.at(-1)).toBe('203.0.113.7')
      }),
      RUNS,
    )
  })
})

describe('bytes and frames', () => {
  test('base64url reads back what it wrote', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (bytes) => {
        const written = base64url(bytes)
        expect(written).toMatch(/^[\w-]*$/)
        expect(unbase64url(written)).toEqual(Uint8Array.from(bytes))
      }),
      RUNS,
    )
  })

  test('a frame of a client is one of the three, or none', async () => {
    const near = fc.record(
      {
        t: fc.constantFrom('ping', 'emit', 'rpc', 'x'),
        e: fc.jsonValue(),
        id: fc.jsonValue(),
        m: fc.jsonValue(),
        d: fc.jsonValue(),
      },
      { requiredKeys: [] },
    )
    await fc.assert(
      fc.property(
        fc.oneof(
          near.map((v) => JSON.stringify(v)),
          fc.json(),
          fc.string(),
        ),
        (sent) => {
          const frame = parseFrame(sent)
          if (frame?.t === 'emit') expect(typeof frame.e).toBe('string')
          else if (frame?.t === 'rpc') {
            expect(typeof frame.m).toBe('string')
            expect(Number.isInteger(frame.id)).toBe(true)
          } else expect(frame === null || frame.t === 'ping').toBe(true)
        },
      ),
      RUNS,
    )
  })

  test('a relayed frame reads back the same, and other text is none', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.option(fc.string()), fc.string(), (i, r, m) => {
        expect(decodeRelay(encodeRelay({ i, r, m }))).toEqual({ i, r, m })
        expect(decodeRelay(m)).toBeUndefined()
      }),
      RUNS,
    )
  })

  test('the header of a proxy never throws, and is not longer than what came', async () => {
    const start = fc.constantFrom(
      [...new TextEncoder().encode('PROXY TCP4 1.2.3.4 5.6.7.8 1 2\r\n')],
      [...new TextEncoder().encode('PROXY ')],
      [13, 10, 13, 10, 0, 13, 10, 81, 85, 73, 84, 10, 0x21, 0x11, 0, 12],
      [13, 10, 13, 10, 0, 13, 10, 81, 85, 73, 84, 10],
      [],
    )
    await fc.assert(
      fc.property(start, fc.uint8Array({ maxLength: 60 }), fc.nat(60), (head, rest, cut) => {
        const bytes = Uint8Array.from([...head, ...rest]).subarray(0, cut + 1)
        const header = parseProxyHeader(bytes)
        if (header.state !== 'done') return
        expect(header.length).toBeLessThanOrEqual(bytes.length)
        if (header.source) expect(header.source.port).toBeLessThanOrEqual(65_535)
      }),
      RUNS,
    )
  })

  test('an element of a certificate ends inside its bytes, or is refused', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 60 }), (bytes) => {
        let element: ReturnType<typeof read>
        try {
          element = read(bytes)
        } catch (error) {
          expect(String(error)).toContain('DER: ')
          return
        }
        expect(element.end).toBeLessThanOrEqual(bytes.length)
        try {
          for (const child of children(element))
            expect(child.end).toBeLessThanOrEqual(element.body.length)
        } catch (error) {
          expect(String(error)).toContain('DER: ')
        }
      }),
      RUNS,
    )
  })
})
