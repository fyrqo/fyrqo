/**
 * The languages of an app in a server in Duoryn. The rules of addresses and links are checked with the vectors that the
 * other two runtimes are tested against, and a whole app with the answers of its server in JavaScript.
 */
import { beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vectors from '../packages/fyrqo/spec/fixtures/i18n.json'
import { type LanguageOptions, languagesCode } from '../packages/fyrqo/src/cli/duo-locale.ts'
import { scriptHints } from '../packages/fyrqo/src/cli/i18n/locale-info.ts'
import { text } from '../packages/fyrqo/src/compiler/duoryn/build.ts'
import { hasDuoryn } from './fixtures/duoryn-both.ts'

const PARTS = resolve(import.meta.dir, '../packages/fyrqo/src/compiler/duoryn/server')

/** Runs a program with the parts of the server beside it, and gives the lines that it prints. */
function printed(main: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-locale-'))
  try {
    for (const name of ['server.duo', 'locale.duo']) cpSync(join(PARTS, name), join(dir, name))
    writeFileSync(join(dir, 'main.duo'), main)
    const compiler = process.env.FYRQO_DUORYN ?? ''
    const program = join(dir, 'main')
    execFileSync(process.execPath, [compiler, 'build', join(dir, 'main.duo'), '-o', program])
    return execFileSync(program, { encoding: 'utf8' }).trimEnd().split('\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The options of a vector as a build has them, which always knows the scripts of the languages. */
function optionsOf(given: unknown): LanguageOptions {
  const o = given as LanguageOptions
  const locales = o.locales.map(({ code }) => code)
  const scripts = scriptHints({ ...o, locales, metadata: {} } as never)
  return { ...o, scripts: o.scripts ?? scripts }
}

describe.if(hasDuoryn)('the shared vectors', () => {
  const settings: string[] = []
  /** The constant with these settings. */
  const settingsOf = (o: LanguageOptions): string => {
    const code = languagesCode(o)
    if (!settings.includes(code)) settings.push(code)
    return `L${settings.indexOf(code)}`
  }
  const cases: { name: string; code: string; wanted: unknown }[] = []
  for (const { name, options, request, expect: wanted } of vectors.resolve) {
    const o = optionsOf(options)
    const { host, pathname, search } = new URL(request.url)
    const cookie = /(?:^|; )fyrqo-locale=([^;]*)/.exec(request.cookie ?? '')?.[1] ?? ''
    const asked = [pathname, search, cookie, request.acceptLanguage ?? '', request.userAgent ?? '']
    const l = settingsOf(o)
    if ('country' in request && request.country) continue
    const status = o.redirectStatus ?? 302
    const code = `said(${l}, ${text(pathname)}, ${text(host)}, ${asked
      .slice(1)
      .map((part = '') => text(part))
      .join(', ')}, ${status})`
    cases.push({ name: `address: ${name}`, code, wanted })
  }
  for (const c of vectors.links) {
    const o = optionsOf(c.options)
    const at = (code: string): number => o.locales.findIndex((l) => l.code === code)
    const code = `toJson(linkIn(${settingsOf(o)}, ${text(c.href)}, ${at(c.target)}, ${at(c.current)}, ${text(c.protocol ?? 'https:')}, false))`
    cases.push({ name: `link: ${c.name}`, code, wanted: c.expect })
  }
  for (const c of vectors.named) {
    const o = optionsOf(c.options)
    const at = (code: string): number => o.locales.findIndex((l) => l.code === code)
    const to = at(c.hreflang ?? '')
    const code = `toJson(linkIn(${settingsOf(o)}, ${text(c.href)}, ${to < 0 ? at(c.locale) : to}, ${at(c.locale)}, "https:", ${to >= 0}))`
    cases.push({ name: `named link: ${c.name}`, code, wanted: c.expect })
  }
  for (const c of vectors.head) {
    const o = optionsOf(c.options)
    const at = o.locales.findIndex((l) => l.code === c.locale)
    const code = `toJson(languageLinks(${settingsOf(o)}, ${text(c.path)}, ${at}, ${text(c.search)}, "", "https:", false, false))`
    cases.push({ name: `head: ${c.name}`, code, wanted: c.expect })
  }
  const main = (): string => `use http
use locale
use pattern
use server
use web

${settings.map((code, i) => `const L${i}: Languages = ${code}`).join('\n')}

fn said(l: Languages, path: Text, host: Text, search: Text, cookie: Text, accept: Text, agent: Text, status: Int) -> Text {
    var it = languageNamed(l, path, host, search)
    if it.how == "" { it = languageAsked(l, it.path, search, cookie, accept, agent, status) }
    var out = "{\\"locale\\":" + toJson(l.codes[it.lang]) + ",\\"path\\":" + toJson(it.path) + ",\\"matched\\":" + toJson(it.how)
    if it.moved != "" { out += ",\\"redirect\\":" + toJson(it.moved) + ",\\"status\\":" + intText(it.status) }
    if it.missing { out += ",\\"notFound\\":true" }
    if it.vary.len > 0 { out += ",\\"vary\\":" + toJson(it.vary) }
    return out + "}"
}

fn main() uses console {
${cases.map(({ code }) => `    print(${code})`).join('\n')}
}
`
  let lines: string[] = []
  beforeAll(() => {
    lines = printed(main())
  }, 60_000)
  for (const [i, { name, wanted }] of cases.entries())
    test(name, () => expect(JSON.parse(lines[i] ?? 'null')).toEqual(wanted))
})
