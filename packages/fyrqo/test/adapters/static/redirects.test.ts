import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sayRedirects } from '../../../src/adapters/static/redirects.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-redirects-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
mkdirSync(join(dir, 'services'))
mkdirSync(join(dir, 'empty'))
for (const file of ['index.html', 'about.html', 'services/index.html', 'plan.pdf', 'über uns.html'])
  writeFileSync(join(dir, file), '')

/** What the build says of these rules, for a site with these pages. */
function said(rules: string, pages = ['/', '/about', '/services/']): string[] {
  writeFileSync(join(dir, '_redirects'), rules)
  const lines: string[] = []
  sayRedirects(dir, pages, (line) => lines.push(line))
  return lines
}

test('rules that work are passed over', () => {
  const rules = `
# /about /nowhere 301
/old        /about          301
/pdf        /plan.pdf?v=2#top
/firm       /%C3%BCber%20uns 302
/services   /services/      301
/home       /
/shop/*     https://shop.acme.dev/:splat 301
/blog/:slug /news/:slug     301
/a          /b              301
/b          /about          301
/api/*      /.netlify/functions/:splat 200
/form       /.netlify/functions/form 200
/about      /en/about       302  Country=au,nz
/about      id=:id  /old    301
/           /about          301!
`
  // One target is missing: a condition changes nothing about that.
  expect(said(rules)).toEqual([expect.stringMatching(/no file for: \/about → \/en\/about$/)])
})

test('where one page answers for every address, no target is missing', () => {
  expect(said('/old /app/settings 301\n/* /index.html 200')).toEqual([])
})

test('a target that the build has no file for is named', () => {
  const [line, ...more] = said('/old /abuot 301\n/x /empty\n/y //other.dev/z')
  expect(line).toEndWith('no file for: /old → /abuot, /x → /empty')
  expect(more).toEqual([])
})

test('so is a rule for the address of a page, also one with a pattern', () => {
  const [line, ...more] = said('/about https://acme.dev/ 301\n/services/* /\n/:page /')
  expect(line).toContain('/about (/about), /services/* (/services/), /:page (/about).')
  expect(more).toEqual([])
})

test('a dot in a rule is a dot, and no file is no message', () => {
  expect(said('/abou. / 301')).toEqual([])
  rmSync(join(dir, '_redirects'))
  sayRedirects(dir, ['/'], () => expect.unreachable())
})
