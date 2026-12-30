/**
 * The docs keep up with the code: every import path `fyrqo` publishes and every command and option of its CLI is in
 * docs/guide (the docs www.fyrqo.com serves). A new export or command without docs fails here, in the same PR.
 */

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Glob } from 'bun'
import { parseSync } from 'oxc-parser'
import { OLD_KEYS } from '../packages/fyrqo/src/cli/builtins.ts'
import { BUDGETS } from '../packages/fyrqo/src/cli/framework-sizes.ts'
import { HELP } from '../packages/fyrqo/src/cli/help.ts'
import { RUNTIMES } from '../packages/fyrqo/src/cli/runtimes.ts'
import { DEV_PORT } from '../packages/fyrqo/src/config/defaults.ts'
import { BAR } from './coverage-check.ts'

const root = join(import.meta.dir, '..')
const guide = join(root, 'docs', 'guide')
const pages = readdirSync(guide).filter((f) => f.endsWith('.md'))
const text = (names: string[]): string =>
  names.map((f) => readFileSync(join(guide, f), 'utf8')).join('\n')
const docs = text(pages)
const cliDoc = readFileSync(join(guide, 'cli.md'), 'utf8')

/** Exports an app never imports by name, and who does. */
const NOT_FOR_APPS: Record<string, string> = {
  './package.json': 'package metadata',
  './jsx-runtime': 'loaded by TypeScript and the compiler from `"jsxImportSource": "fyrqo"`',
  './jsx-dev-runtime': 'loaded by TypeScript and the compiler from `"jsxImportSource": "fyrqo"`',
  './adapters/cloudflare/runtime': 'imported by the Worker the Cloudflare adapter generates',
  './framework-sizes': "www.fyrqo.com's build measures the runtime with it",
}

/** The import paths that `fyrqo` publishes, as in its package.json. */
function published(): string[] {
  const pkg: unknown = JSON.parse(
    readFileSync(join(root, 'packages', 'fyrqo', 'package.json'), 'utf8'),
  )
  const exports =
    typeof pkg === 'object' && pkg !== null ? Object.keys(Reflect.get(pkg, 'exports') ?? {}) : []
  expect(exports.length).toBeGreaterThan(10)
  return exports
}

test('the README names every runtime, and has a row for every adapter and target', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const places = published()
    .map((path) => path.slice(2))
    .filter(
      (path) => /^(adapters\/[a-z-]+|tauri|extension)$/.test(path) && path !== 'adapters/utils',
    )
  expect(places.length).toBeGreaterThan(10)
  const missing = [
    ...places.filter((path) => !readme.includes(`| \`fyrqo/${path}\``)),
    ...RUNTIMES.filter((name) => name !== 'ts' && !readme.includes(`--runtime ${name}`)),
    ...readdirSync(join(root, 'packages', 'fyrqo', 'src', 'targets')).filter(
      (name) => !new RegExp(`src/targets/ .*\\b${name}\\b`).test(readme),
    ),
  ]
  expect(missing).toEqual([])
})

test('every import path fyrqo publishes is documented in docs/guide', () => {
  const exports = published()
  const missing = exports
    .filter((e) => !(e in NOT_FOR_APPS))
    .map((e) => (e === '.' ? 'fyrqo' : `fyrqo/${e.slice(2)}`))
    .filter((spec) => !docs.includes(`'${spec}'`) && !docs.includes(`\`${spec}\``))
  expect(missing).toEqual([])
})

test('every command and option of `fyrqo --help` is in docs/guide/cli.md', () => {
  const [commands = '', options = ''] = (HELP.split('Commands:')[1] ?? '').split('Options:')
  const names: string[] = []
  for (const [, cmd = '', sub = ''] of commands.matchAll(
    /^ {2}([a-z0-9]+)(?: (<[^>]+>|[a-z][a-z-]*))?/gm,
  )) {
    if (sub.startsWith('<'))
      for (const s of sub.slice(1, -1).split('|')) names.push(`fyrqo ${cmd} ${s}`)
    else names.push(sub ? `fyrqo ${cmd} ${sub}` : `fyrqo ${cmd}`)
  }
  expect(names.length).toBeGreaterThan(8)
  const flags = [...options.matchAll(/--[a-z][a-z-]*/g)].map((m) => m[0])
  expect(flags.length).toBeGreaterThan(4)
  const missing = [
    ...names.filter((n) => !cliDoc.includes(`\`${n}`)),
    ...flags.filter((f) => !cliDoc.includes(f)),
  ]
  expect(missing).toEqual([])
})

test('every FYRQO_… variable of the guide is one that the code reads', () => {
  const code = ['packages/fyrqo/src', 'packages/create-fyrqo/src', 'crates']
    .flatMap((dir) =>
      [...new Glob('**/*.{ts,tsx,rs}').scanSync(join(root, dir))].map((f) => join(root, dir, f)),
    )
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')
  // Read by its name (`'FYRQO_JOBS'`, `env.FYRQO_JOBS`) or by how it starts (`FYRQO_SERVICE_${name}`). A name in a
  // comment or in the text of an option is no reading.
  const read = [...code.matchAll(/['".`](FYRQO_[A-Z_]+)(?=['"]|\$\{|[^\w`])/g)].map(
    (m) => m[1] ?? '',
  )
  // A server reads this one only to say that it is gone.
  const gone = 'FYRQO_MODE'
  const isRead = (name: string): boolean =>
    name !== gone && read.some((r) => r === name || (r.endsWith('_') && name.startsWith(r)))
  expect(isRead('FYRQO_JOBS')).toBeTrue()
  // The page of the releases also names what an earlier one read.
  const now = text(pages.filter((f) => f !== 'upgrading.md'))
  const named = new Set([...now.matchAll(/\bFYRQO_[A-Z_]+[A-Z]\b/g)].map((m) => m[0]))
  expect([...named].filter((name) => !isRead(name))).toEqual([])
})

test('the sizes the README and the guide quote are the budgets the size check enforces', () => {
  const kb = (bytes: number): number => Number((bytes / 1024).toFixed(2))
  const router = Math.round(kb(BUDGETS.router))
  const about = (bytes: number): string => (bytes / 1024).toFixed(1)
  // Where a size is quoted, and the sentence it is quoted in: a budget that moves fails here until the
  // sentence says the new number.
  const quoted: [file: string, text: string][] = [
    ['README.md', `is **${kb(BUDGETS.runtime)} KB brotli**`],
    ['README.md', `under **${kb(BUDGETS.loader)} KB**`],
    ['README.md', `client navigation (${router} KB)`],
    ['README.md', `opt-in ${router} KB client router`],
    [
      'docs/guide/contributing.md',
      `the runtime must stay under ${kb(BUDGETS.runtime)} KB brotli, the loader under ${kb(BUDGETS.loader)} KB, the store under ${kb(BUDGETS.store)} KB and the client router under ${kb(BUDGETS.router)} KB`,
    ],
    ['docs/guide/navigation.md', `about ${router} KB, loaded once`],
    ['docs/guide/navigation.md', `(about ${router} KB, compressed)`],
    ['README.md', `cookie consent if you need to. About ${about(BUDGETS.store)} KB.`],
    ['docs/guide/i18n.md', `the runtime is about ${about(BUDGETS.i18n)} KB`],
    ['docs/guide/streaming.md', `script, under ${kb(BUDGETS['stream-swap'])} KB compressed`],
    ['docs/ARCHITECTURE.md', `the inlined loader, under ${kb(BUDGETS.loader)} KB`],
  ]
  const missing = quoted.filter(
    ([file, text]) => !readFileSync(join(root, file), 'utf8').includes(text),
  )
  expect(missing).toEqual([])
})

test('the plugins page prints both halves of the plugin in examples/rust-app', () => {
  const read = (file: string): string => readFileSync(join(root, file), 'utf8')
  /** Without comments: the example has its own. */
  const code = (text: string): string => text.replace(/^ *\/\/.*\n/gm, '')
  /** The first sample of the page with this title. */
  const printed = (title: string): string => {
    const sample = read('docs/guide/plugins.md').split(`title="${title}"\n`)[1]?.split('```')[0]
    if (!sample) throw new Error(`plugins.md has no sample ${title}`)
    return code(sample)
  }
  const call = (text: string): string => text.slice(text.indexOf('definePlugin({'))
  const example = code(read('examples/rust-app/src/plugins/tenant.ts'))
  // The page names the Rust half further down.
  const alone = call(example).replace(/^ *rust: .*\n/m, '')
  expect(call(printed('src/plugins/tenant.ts'))).toBe(alone)
  expect(code(read('examples/rust-app/server/src/lib.rs'))).toContain(printed('server/src/lib.rs'))
})

test('no empty line cuts a table of the README or the guide in two', () => {
  const files = readdirSync(guide).filter((f) => f.endsWith('.md'))
  const cut = ['README.md', ...files.map((f) => `docs/guide/${f}`)].flatMap((file) => {
    // Code has lines that start with a bar too: they are emptied, so that the others keep their numbers.
    const lines = readFileSync(join(root, file), 'utf8')
      .replace(/^ *```[\s\S]*?^ *```/gm, (code) => code.replace(/.+/g, ''))
      .split('\n')
    // The first row is the head, with a line of dashes below it.
    const headless = (line: string, i: number): boolean =>
      line.startsWith('|') &&
      !lines[i - 1]?.startsWith('|') &&
      !/^\|[ :|-]+$/.test(lines[i + 1] ?? '')
    return lines.flatMap((line, i) => (headless(line, i) ? [`${file}:${i + 1}`] : []))
  })
  expect(cut).toEqual([])
})

test('AGENTS.md names every example app', () => {
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8')
  const row = agents.split('\n').find((l) => l.startsWith('| `examples/` |')) ?? ''
  const named = [...row.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]).sort()
  const apps = readdirSync(join(root, 'examples'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  expect(named).toEqual(apps)
})

/** Tags removed until none is left: one pass can leave one made of the pieces around another (`<<b>b>`). */
function withoutTags(text: string): string {
  let out = text
  for (let before = ''; before !== out; ) {
    before = out
    out = out.replace(/<[^>]+>/g, '')
  }
  return out
}

/**
 * A heading's id as www.fyrqo.com makes it (`slugify` in the site's `build-content.ts`), from the heading's text:
 * links become their text, and code, emphasis and punctuation drop out.
 */
const headingId = (text: string): string =>
  withoutTags(text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase())
    .replace(/&[a-z]+;/g, '')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')

test('every link between guide pages goes to a page and a heading that exist', () => {
  const dir = join(root, 'docs/guide')
  const pages = new Map<string, Set<string>>()
  const texts = new Map<string, string>()
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
    const text = readFileSync(join(dir, file), 'utf8')
    // Fenced code is not headings or links.
    const prose = text.replace(/^```[\s\S]*?^```/gm, '')
    const ids = new Set([...prose.matchAll(/^#{2,6} (.+)$/gm)].map((m) => headingId(m[1] ?? '')))
    const page = file.replace(/\.md$/, '').replace(/^\d+-/, '')
    pages.set(page, ids)
    texts.set(page, prose)
  }
  const broken: string[] = []
  for (const [page, prose] of texts)
    for (const [link = '', docs, slug, anchor] of prose.matchAll(
      /\]\((\/docs(?:\/([\w-]+))?)?(?:#([\w-]+))?\)/g,
    )) {
      if (!docs && !anchor) continue
      // `/docs` is the introduction; a bare `#anchor` is this page.
      const target = docs ? (slug ?? 'introduction') : page
      const ids = pages.get(target)
      if (!ids) broken.push(`${page}: ${link} is not a page`)
      else if (anchor && !ids.has(anchor)) broken.push(`${page}: ${link} is not a heading`)
    }
  expect(broken).toEqual([])
})

/** Each guide page's lines outside fenced code blocks, with their line numbers. */
const prose = (file: string) => {
  let fenced = false
  return readFileSync(join(guide, file), 'utf8')
    .split('\n')
    .map((text, i) => ({ text, at: `${file}:${i + 1}` }))
    .filter(({ text }) => {
      if (/^\s*(```|~~~)/.test(text)) fenced = !fenced
      return !fenced
    })
}

test('a guide page never skips a heading level (screen readers list the outline; Lighthouse fails a skip)', () => {
  // The page's title is its h1; a section under it is an h2, never an h3 straight under the title.
  const skips = pages.flatMap((file) => {
    let level = 1
    return prose(file).flatMap(({ text, at }) => {
      const m = /^(#{1,6}) /.exec(text)
      if (!m?.[1]) return []
      const next = m[1].length
      const skipped = next > level + 1
      level = next
      return skipped ? [`${at}: ${text}`] : []
    })
  })
  expect(skips).toEqual([])
})

test('every table names each column in its header row (a data cell without a header fails axe and Lighthouse)', () => {
  const empty = pages.flatMap((file) =>
    prose(file).flatMap(({ text, at }, i, all) => {
      const next = all[i + 1]?.text ?? ''
      if (!/^\|/.test(text) || !/^\|\s*:?-{3,}/.test(next)) return []
      const cells = text
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
      return cells.some((c) => c.trim() === '') ? [`${at}: ${text}`] : []
    }),
  )
  expect(empty).toEqual([])
})

/** Languages whose name is not what their files end with. */
const FENCES: Record<string, string> = {
  ...{ mjs: 'js', rs: 'rust', yml: 'yaml', duo: 'duoryn', dockerignore: 'text' },
}

test('a sample with a file name says the language of that file: markup in a `ts` fence is read as an error', () => {
  const wrong = pages.flatMap((page) =>
    [...text([page]).matchAll(/^ *```(\w+) [^\n]*?title="[^"\n]*\.(\w+)"/gm)]
      .filter(([, lang, end = '']) => lang !== (FENCES[end] ?? end))
      .map(([fence]) => `${page}: ${fence.trim()}`),
  )
  expect(wrong).toEqual([])
})

test('guide examples can be copied without duplicate route exports or incomplete calls', () => {
  const broken: string[] = []
  for (const [, sample = ''] of docs.matchAll(/^ *```ts\b[^\n]*\n([\s\S]*?)^ *```/gm)) {
    const code = sample.trim()
    if (
      !/^(?:export const (?:revalidate|cache) =|const \w+ = mutation\(|(?:api|security): \{|^- )/m.test(
        code,
      )
    )
      continue
    const exports = [...code.matchAll(/^export const (\w+)\s*=/gm)].map((m) => m[1])
    if (exports.length !== new Set(exports).size)
      broken.push(`Repeated route export in ${code.split('\n')[0]}`)
    const error = parseSync('guide.ts', code, { sourceType: 'module' }).errors[0]
    if (error) broken.push(`${code.split('\n')[0]} — ${error.message}`)
  }
  expect(broken).toEqual([])
})

test('the guide names the plugins, not the options they replaced', () => {
  // These pages tell what the options were, and the last two are generated from the types.
  const history = ['upgrading.md', 'plugins.md', 'roadmap.md', 'config.md', 'api.md']
  // `security` alone is a word of OpenAPI too.
  const old = OLD_KEYS.map((k) => k.key).filter((key) => key.includes('.'))
  expect(old.length).toBeGreaterThan(10)
  const found = pages
    .filter((f) => !history.includes(f))
    .flatMap((f) =>
      text([f])
        .split('\n')
        .flatMap((line, i) =>
          old
            .filter((key) => new RegExp(`\`${key.replaceAll('.', '\\.')}\\b`).test(line))
            // "(`app.etag: true` before)" and "was `server.compression`" say so themselves.
            .filter((key) => !new RegExp(`(?:was \`${key}|${key}[^)]* before\\))`).test(line))
            .map((key) => `${f}:${i + 1}: ${key}`),
        ),
    )
  expect(found).toEqual([])
})

test("the guide's oldest Bun, development port and coverage gates are the ones in the code", () => {
  const engine = /"bun": ">=([\d.]+)"/.exec(
    readFileSync(join(root, 'packages', 'fyrqo', 'package.json'), 'utf8'),
  )?.[1]
  const now = text(pages.filter((f) => f !== 'upgrading.md'))
  const named = [...now.matchAll(/\bBun(?:\]\([^)]*\))? (\d[\d.]*\d) (?:or newer|and later)/g)]
  expect(named.length).toBeGreaterThan(0)
  for (const [said, version] of named) expect(version, said).toBe(engine ?? '')
  for (const [said, port] of now.matchAll(/localhost:(\d+)\/_fyrqo\/dev\b/g))
    expect(port, said).toBe(String(DEV_PORT))
  expect(text(['contributing.md'])).toContain(
    `${BAR.lines * 100}% of lines and ${BAR.functions * 100}% of functions`,
  )
})
