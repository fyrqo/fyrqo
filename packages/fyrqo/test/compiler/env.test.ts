import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import {
  builtInEnv,
  compile,
  envReads,
  fyrqoPlugin,
  inlineEnv,
  inlineEnvSource,
  mayReadEnv,
} from '../../src/compiler/index.ts'

const env = { publicPrefix: 'FYRQO_PUBLIC_', values: { FYRQO_PUBLIC_API: 'https://api.test/"v1"' } }
const inline = (code: string): { code: string; serverOnly: string[] } =>
  inlineEnv(code, parseSync('x.ts', code, { lang: 'ts' }).program, env)

describe('environment variables in a module', () => {
  test('finds import.meta.env.X and process.env.X, by name or by string key', () => {
    const code = `const a = import.meta.env.A, b = process.env.B
const c = import.meta.env['C'], d = process.env["D"]
const whole = process.env, dynamic = import.meta.env[a], other = config.env.E, text = 'process.env.F'`
    const reads = envReads(parseSync('x.ts', code, { lang: 'ts' }).program)
    expect(reads.map((r) => `${r.object}.${r.name}`)).toEqual([
      'import.meta.env.A',
      'process.env.B',
      'import.meta.env.C',
      'process.env.D',
    ])
    expect(code.slice(reads[2]?.start, reads[2]?.end)).toBe("import.meta.env['C']")
  })

  test('a public variable becomes its value at build time, or undefined when it is not set', () => {
    const out = inline(
      'export const api = import.meta.env.FYRQO_PUBLIC_API\nexport const id = import.meta.env.FYRQO_PUBLIC_ID ?? "none"',
    )
    expect(out.code).toBe(
      'export const api = "https://api.test/\\"v1\\""\nexport const id = undefined ?? "none"',
    )
    expect(out.serverOnly).toEqual([])
  })

  test('other variables are left as written and listed; DEV and NODE_ENV are the build’s own', () => {
    const code =
      'const a = [import.meta.env.DEV, process.env.NODE_ENV, process.env.STRIPE_KEY, import.meta.env.MODE, process.env.FYRQO_PUBLIC_API, process.env.STRIPE_KEY]'
    const out = inline(code)
    expect(out.code).toBe(code)
    expect(out.serverOnly).toEqual([
      'process.env.STRIPE_KEY',
      'import.meta.env.MODE',
      'process.env.FYRQO_PUBLIC_API',
    ])
  })

  test('with a stage, DEV and NODE_ENV become what the bundle defines for it', () => {
    // The Rust translator has no bundler to define them: the same transform resolves them, from the
    // same values, so a page that branches on one is the same page on both runtimes.
    const code =
      'const a = [import.meta.env.DEV, process.env.NODE_ENV, import.meta.env["DEV"], process.env.STRIPE_KEY]'
    const at = (dev: boolean): { code: string; serverOnly: string[] } =>
      inlineEnv(code, parseSync('x.ts', code, { lang: 'ts' }).program, { ...env, dev })
    expect(at(false).code).toBe('const a = [false, "production", false, process.env.STRIPE_KEY]')
    expect(at(true).code).toBe('const a = [true, "development", true, process.env.STRIPE_KEY]')
    expect(at(false).serverOnly).toEqual(['process.env.STRIPE_KEY'])
    expect(builtInEnv(false)).toEqual({
      'import.meta.env.DEV': 'false',
      'import.meta.env.FORM': 'undefined',
      'process.env.NODE_ENV': '"production"',
    })
    expect(builtInEnv(true)).toEqual({
      'import.meta.env.DEV': 'true',
      'import.meta.env.FORM': 'undefined',
      'process.env.NODE_ENV': '"development"',
    })
  })

  test('a module that reads no variable is not parsed', () => {
    expect(mayReadEnv('const environment = meta.environment')).toBe(false)
    expect(mayReadEnv('process?.env.X')).toBe(true)
    // Not valid TypeScript: it would fail to parse, so getting it back shows it was left alone.
    const text = 'this is not code'
    expect(inlineEnvSource('x.ts', text, env)).toEqual({ code: text, serverOnly: [] })
    expect(
      inlineEnvSource(
        'x.tsx',
        'export const A = () => <a href={import.meta.env.FYRQO_PUBLIC_API} />',
        env,
      ).code,
    ).toContain('href={"https://api.test/')
  })
})

describe('compile with env', () => {
  const page = `import { db } from './db.server.ts'
export const loader = () => ({ rows: db(process.env.DATABASE_URL) })
export default function Page() {
  return <button onClick={() => {}}>{import.meta.env.FYRQO_PUBLIC_API}</button>
}
`
  test('a loader may read any variable: it is removed from browser code before the check', () => {
    const out = compile(page, 'src/routes/+page.tsx', { mode: 'dom', env })
    expect(out.serverEnv).toBeUndefined()
    expect(out.code).not.toContain('DATABASE_URL')
    expect(out.code).toContain('"https://api.test/\\"v1\\""')
    expect(out.code).not.toContain('import.meta.env')
  })

  test('the server build inlines the same value, so both render the same HTML', () => {
    const out = compile(page, 'src/routes/+page.tsx', { mode: 'ssr', env })
    expect(out.code).toContain('"https://api.test/\\"v1\\""')
    expect(out.code).toContain('process.env.DATABASE_URL')
    expect(out.serverEnv).toEqual(['process.env.DATABASE_URL'])
  })

  test('code that stays in the browser and reads a server variable is reported', () => {
    const out = compile(
      'export const Buy = () => <button onClick={() => pay(process.env.STRIPE_KEY)}>Buy</button>',
      'src/components/Buy.tsx',
      { mode: 'dom', env },
    )
    expect(out.serverEnv).toEqual(['process.env.STRIPE_KEY'])
  })

  test('without `env` nothing is inlined or reported', () => {
    const out = compile(page, 'src/routes/+page.tsx', { mode: 'ssr' })
    expect(out.code).toContain('import.meta.env.FYRQO_PUBLIC_API')
    expect(out.serverEnv).toBeUndefined()
  })
})

describe('the plugin and env', () => {
  const dir = join(import.meta.dir, '.env-plugin')
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  test("inlines in the app's .ts and .tsx modules, reports server variables, and leaves packages alone", async () => {
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(
      join(dir, 'node_modules', 'pkg', 'package.json'),
      '{"name":"pkg","main":"index.js"}',
    )
    writeFileSync(
      join(dir, 'node_modules', 'pkg', 'index.js'),
      'export const debug = typeof process !== "undefined" && process.env.PKG_DEBUG\nexport const pub = import.meta.env.FYRQO_PUBLIC_API',
    )
    writeFileSync(
      join(dir, 'config.ts'),
      'export const api: string | undefined = import.meta.env.FYRQO_PUBLIC_API\nexport const key = process.env.STRIPE_KEY',
    )
    writeFileSync(join(dir, 'plain.ts'), 'export const plain = 1')
    writeFileSync(
      join(dir, 'entry.tsx'),
      `import { debug, pub } from 'pkg'
import { api, key } from './config.ts'
import { plain } from './plain.ts'
export const all = [debug, pub, api, key, plain, import.meta.env.FYRQO_PUBLIC_API]`,
    )
    const reported: Record<string, string[]> = {}
    const result = await Bun.build({
      entrypoints: [join(dir, 'entry.tsx')],
      target: 'browser',
      plugins: [
        fyrqoPlugin({
          mode: 'dom',
          root: dir,
          env,
          onServerEnv: (file, reads) => {
            reported[file.slice(dir.length + 1)] = reads
          },
        }),
      ],
    })
    expect(result.success).toBe(true)
    const code = (await result.outputs[0]?.text()) ?? ''
    expect(code.match(/https:\/\/api\.test/g)).toHaveLength(2)
    // The package's own reads: not inlined, not reported.
    expect(code).toContain('process.env.PKG_DEBUG')
    expect(code).toContain('import.meta.env.FYRQO_PUBLIC_API')
    expect(reported).toEqual({ 'config.ts': ['process.env.STRIPE_KEY'] })
  })
})
