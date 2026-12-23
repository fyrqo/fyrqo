import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type HeaderRule, resolveHeaders } from '#config/headers'
import { buildApp } from '../../src/cli/build-command.ts'
import { loadConfig, type ResolvedConfig } from '../../src/cli/config.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const page = (text: string, more = ''): string =>
  `export const prerender = ${more || 'true'}\nexport default function Page() { return <p>${text}</p> }\n`

/** A translated app whose pages are all prerendered, with rules that name some of them. */
const app = (routing: string, more = ''): string =>
  create({
    'fyrqo.config.ts': `${more}
export default {
  i18n: { source: 'en', locales: ['en', 'es'], routing: '${routing}', translatePaths: ${routing.startsWith('prefix')} },
  headers: { '/about': { 'X-Frame-Options': 'DENY' }, '/docs/*': { 'X-Robots-Tag': 'noindex' } },
  rules: { '/docs': { cache: 'public, max-age=60' } },
  ${more ? 'adapter: staticAdapter(),' : ''}
}
`,
    'src/routes/+page.tsx': page('Home'),
    'src/routes/about/+page.tsx': page('About us'),
    'src/routes/docs/[slug]/+page.tsx': page('Docs', "{ entries: () => [{ slug: 'intro' }] }"),
    'src/locales/es.po': `msgid ""
msgstr "Language: es\\n"

msgctxt "route"
msgid "about"
msgstr "acerca"

msgctxt "route"
msgid "docs"
msgstr "documentacion"
`,
  })

const build = async (config: ResolvedConfig): Promise<void> => {
  const { log } = console
  console.log = () => {}
  try {
    await buildApp(config, { sbom: false, version: '0.0.0' })
  } finally {
    console.log = log
  }
}

test('every adapter gets the header and cache rules for the pages in every language', async () => {
  let given: { headers?: readonly HeaderRule[]; prerendered?: string[] } = {}
  const config = await loadConfig(app('prefix-except-source'), 'production')
  config.adapter = {
    name: 'capture',
    build: async (ctx) => {
      given = ctx
    },
  }
  await build(config)
  expect(given.prerendered).toContain('/es/documentacion/intro')
  const sent = (path: string): (string | null | undefined)[] => {
    const headers = resolveHeaders(given.headers ?? [], path)
    return ['x-frame-options', 'x-robots-tag', 'cache-control'].map((name) => headers.get(name))
  }
  expect(sent('/about')).toEqual(sent('/es/acerca'))
  expect(sent('/es/acerca')).toEqual(['DENY', undefined, undefined])
  expect(sent('/es/documentacion/intro')).toEqual(sent('/docs/intro'))
  expect(sent('/es/documentacion/intro')).toEqual([undefined, 'noindex', 'public, max-age=60'])
  expect(sent('/es')).toEqual([undefined, undefined, undefined])
}, 60_000)

const adapter = JSON.stringify(join(import.meta.dir, '../../src/adapters/static/index.ts'))
for (const [routing, about, docs] of [
  ['prefix-except-source', '/es/acerca', '/es/documentacion/intro'],
  ['query', '/about.es.html', '/docs/intro.es.html'],
] as const)
  test(`${routing}: a static export, and its preview`, async () => {
    const root = app(routing, `import { staticAdapter } from ${adapter}`)
    await build(await loadConfig(root, 'production'))
    const rules = readFileSync(join(root, 'dist/static/_headers'), 'utf8').split('\n')
    expect(rules[rules.indexOf(about) + 1]).toBe('  X-Frame-Options: DENY')
    // Cloudflare serves the file at the address without `.html`.
    if (routing === 'query') expect(rules).toContain('/about.es')
    else expect(rules).toContain('/es/documentacion/*')

    const preview = Bun.spawn(
      [process.execPath, join(import.meta.dir, '../../bin/fyrqo.ts'), 'preview'],
      { cwd: root, stdout: 'pipe', stderr: 'pipe' },
    )
    const timer = setTimeout(() => preview.kill(), 20_000)
    try {
      let log = ''
      for await (const chunk of preview.stdout) {
        log += new TextDecoder().decode(chunk)
        if (log.includes('http://')) break
      }
      const origin = /http:\/\/[^ ]+?(?=\/)/.exec(log)?.[0]
      const ask = async (path: string): Promise<(string | null)[]> => {
        const { status, headers } = await fetch(origin + path)
        return [String(status), headers.get('x-frame-options'), headers.get('x-robots-tag')]
      }
      expect(await ask(about)).toEqual(['200', 'DENY', null])
      expect(await ask(docs)).toEqual(['200', null, 'noindex'])
      expect((await ask('/es/nothing'))[0]).toBe('404')
    } finally {
      clearTimeout(timer)
      preview.kill()
      await preview.exited
    }
  }, 60_000)
