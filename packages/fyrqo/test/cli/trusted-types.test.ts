/** Trusted Types policies by name: those the app's Content-Security-Policy allows, and those its browser code makes. */
import { afterAll, expect, spyOn, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HeaderRule } from '#config/headers'
import { buildApp } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { allowedPolicies } from '../../src/cli/trusted-types.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const plugins = JSON.stringify(join(import.meta.dir, '../../src/cli/builtin-plugins.ts'))
const config = (options: string, more = '') =>
  `import { securityHeaders } from ${plugins}\nexport default { plugins: [securityHeaders(${options})], ${more} }`

test('the names an app allows: the lists of every path together, or any name', () => {
  const csp = (value: string, path = '/*'): HeaderRule => ({
    path,
    set: { 'Content-Security-Policy': value, 'X-Other': 'trusted-types no' },
  })
  expect(allowedPolicies([])).toBeUndefined()
  expect(allowedPolicies([csp("default-src 'self'")])).toBeUndefined()
  expect(allowedPolicies([csp("default-src 'self'; trusted-types *")])).toBeUndefined()
  expect(allowedPolicies([csp("trusted-types 'none'")])).toEqual([])
  expect(
    allowedPolicies([
      csp("script-src 'self';  Trusted-Types fyrqo  'allow-duplicates' ; base-uri 'none'"),
      csp("default-src 'none'", '/api/*'),
      csp('trusted-types fyrqo mine', '/shop/*'),
      { path: '/x', set: { 'content-security-policy-report-only': 'trusted-types tried' } },
    ]),
  ).toEqual(['fyrqo', "'allow-duplicates'", 'mine', 'tried'])
})

test('a build names each policy that the browser would refuse, with the line that allows it', async () => {
  const lib = (name: string, code: string) => ({
    [`node_modules/${name}/package.json`]: `{"name":"${name}","type":"module","main":"index.js"}`,
    [`node_modules/${name}/index.js`]: code,
  })
  const root = create({
    'package.json': '{"name":"shop","private":true}',
    'fyrqo.config.ts': config("{ preset: 'strict' }"),
    // As Lit makes its own when it loads. The second one makes none that a build could name.
    ...lib(
      'templates',
      `const t = globalThis.trustedTypes
      const policy = t ? t.createPolicy('templates#1', { createHTML: (s) => s }) : undefined
      export const html = (s) => (policy ? policy.createHTML(s) : s)`,
    ),
    ...lib('cleaner', "export const make = (name) => trustedTypes.createPolicy('x-' + name, {})"),
    'src/routes/+page.tsx': `import { Cart } from '../components/Cart.tsx'
      export default function Home() { return <Cart client:load /> }`,
    'src/components/Cart.tsx': `import { html } from 'templates'
      import { make } from 'cleaner'
      const own = () => window.trustedTypes?.createPolicy?.("cart", { createHTML: (s: string) => s })
      export function Cart() {
        return <button onClick={() => { own(); make('y'); document.title = html('sold') }}>Add</button>
      }`,
  })
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const log = spyOn(console, 'log').mockImplementation(() => {})
  const said = async (): Promise<string[]> => {
    warn.mockClear()
    await buildApp(await loadConfig(root, 'production'), { sbom: false, version: '0.0.0' })
    return warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('Trusted'))
  }
  try {
    const [line = '', ...rest] = await said()
    expect(rest).toEqual([])
    expect(line).toContain('`templates#1` (templates/index.js)')
    expect(line).toContain('`cart` (src/components/Cart.tsx)')
    expect(line).not.toContain('`fyrqo`')
    const allow = /csp: \{ 'trusted-types': \[[^\]]*\] \}/.exec(line)?.[0] ?? ''
    expect(allow).toContain("'fyrqo'")
    // The line does what it says.
    writeFileSync(join(root, 'fyrqo.config.ts'), config(`{ preset: 'strict', ${allow} }`))
    expect(await said()).toEqual([])
    // Fyrqo's own policy needs its place on the list too: with an island, and for the worker of `pwa`.
    const without = "{ csp: { 'trusted-types': ['templates#1', 'cart'] } }"
    writeFileSync(join(root, 'fyrqo.config.ts'), config(without))
    expect(await said()).toEqual([expect.stringContaining('`fyrqo`')])
    writeFileSync(
      join(root, 'src/routes/+page.tsx'),
      'export default function Home() { return <h1>Shop</h1> }',
    )
    expect(await said()).toEqual([])
    writeFileSync(join(root, 'fyrqo.config.ts'), config(without, 'pwa: {}'))
    expect(await said()).toEqual([expect.stringContaining('`fyrqo`')])
  } finally {
    warn.mockRestore()
    log.mockRestore()
  }
})
