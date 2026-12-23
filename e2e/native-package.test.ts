/**
 * End-to-end: an app whose npm packages cannot be bundled (a native part, files next to their code) is built, its
 * output alone is moved to another place, the project is deleted, and the server starts there and answers.
 */
import { afterAll, expect, test } from 'bun:test'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { TSCONFIG } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { freePort } from '../scripts/local-server.ts'

const repo = join(import.meta.dir, '..')
const work = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-packages-e2e-')))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const page = (from: string, code: string): string => `${from}
export const loader = () => ({ text: ${code} })
export default function Page({ data }: { data: { text: string } }) { return <h1>{data.text}</h1> }
`
const manifest = (name: string, more = {}): string =>
  JSON.stringify({ name, version: '1.0.0', main: 'index.js', ...more })

/** One package per way to reach a file next to the code, one with a native part, and one that needs neither. */
const FILES = {
  'tsconfig.json': TSCONFIG,
  'package.json': '{"name":"shop","private":true}',
  'node_modules/by-dirname/package.json': manifest('by-dirname', {
    dependencies: { helper: '1.0.0' },
  }),
  // Node's `import` cannot see this name: only `require` gives it.
  'node_modules/by-dirname/index.js': `const { read } = require('helper')
exports['gr' + 'eet'] = () => read(require('node:path').join(__dirname, 'data', 'greeting.txt'))`,
  'node_modules/by-dirname/data/greeting.txt': 'hello from CommonJS',
  'node_modules/helper/package.json': manifest('helper'),
  'node_modules/helper/index.js':
    "exports.read = (file) => require('node:fs').readFileSync(file, 'utf8').trim()",
  // Generated code in a folder that is no package, as Prisma's client has it.
  'node_modules/client/package.json': manifest('client'),
  'node_modules/client/index.js': "module.exports = { ...require('.client/default') }",
  'node_modules/.client/default.js': `const { join } = require('node:path')
exports.greet = () => require('node:fs').readFileSync(join(__dirname, 'schema.txt'), 'utf8')`,
  'node_modules/.client/schema.txt': 'hello from generated code',
  'node_modules/by-meta/package.json': manifest('by-meta', { type: 'module' }),
  'node_modules/by-meta/index.js': `import { readFileSync } from 'node:fs'
export const greet = () => readFileSync(new URL('./greeting.txt', import.meta.url), 'utf8').trim()`,
  'node_modules/by-meta/greeting.txt': 'hello from an ES module',
  'node_modules/plain/package.json': manifest('plain'),
  'node_modules/plain/index.js': "exports.greet = () => 'hello from the bundle'",
  'src/routes/+page.tsx': page("import { greet } from 'plain'", 'greet()'),
  'src/routes/dirname/+page.tsx': page("import { greet } from 'by-dirname'", 'greet()'),
  'src/routes/meta/+page.tsx': page("import { greet } from 'by-meta'", 'greet()'),
  'src/routes/generated/+page.tsx': page("import { greet } from 'client'", 'greet()'),
  'src/routes/native/+page.tsx': page(
    "import { parseSync } from 'oxc-parser'",
    "parseSync('a.js', 'let native').program.type",
  ),
}

function app(name: string, config: string): string {
  const root = join(work, name)
  for (const [file, text] of Object.entries({ ...FILES, 'fyrqo.config.ts': config })) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  // Linked as an isolated install has them: their own dependencies are beside the real folder, not in the app's.
  for (const [link, to] of [
    ['fyrqo', join(repo, 'packages/fyrqo')],
    ['oxc-parser', realpathSync(join(repo, 'node_modules/oxc-parser'))],
  ] as const)
    symlinkSync(to, join(root, 'node_modules', link), 'dir')
  return root
}

const adapter = (name: string): string =>
  `import { ${name}Adapter } from 'fyrqo/adapters/${name}'\nexport default { adapter: ${name}Adapter() }\n`
const node = Bun.which('node')
const deno = Bun.which('deno')
/** What the adapter's comment asks for, and what the guide adds for a native part. */
const permissions = ['net', 'read', 'env', 'sys', 'ffi'].map((name) => `--allow-${name}`)

for (const [name, config, out, command] of [
  ['bun', 'export default {}', 'dist', [process.execPath, 'index.js']],
  ['node', adapter('node'), 'dist/node', node && [node, 'index.js']],
  ['deno', adapter('deno'), 'dist/deno', deno && [deno, 'run', ...permissions, 'server.js']],
] as const)
  test.skipIf(!command)(
    `${name}: the output starts without the project and its node_modules`,
    async () => {
      const root = app(name, config)
      const built = Bun.spawnSync([process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', 'build'], {
        cwd: root,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const said = `${built.stdout.toString()}${built.stderr.toString()}`
      expect(built.exitCode, said).toBe(0)
      const image = join(work, `image-${name}`)
      cpSync(join(root, out), image, { recursive: true })
      rmSync(root, { recursive: true })
      const port = freePort()
      const server = Bun.spawn([...(command ?? [])], {
        cwd: image,
        // An empty home: Bun would fetch a missing package from its cache there, and hide the fault.
        env: { PATH: process.env.PATH, HOME: image, PORT: String(port), FYRQO_WORKERS: '1' },
        stdout: 'ignore',
        stderr: 'pipe',
      })
      const get = (path: string): Promise<string> =>
        fetch(`http://localhost:${port}${path}`)
          .then(async (r) => `${r.status} ${/<h1>(.*?)<\/h1>/.exec(await r.text())?.[1]}`)
          .catch(() => 'down')
      try {
        for (let i = 0; i < 100 && (await get('/')) === 'down' && server.exitCode === null; i++)
          await Bun.sleep(100)
        const seen = {
          plain: await get('/'),
          dirname: await get('/dirname'),
          meta: await get('/meta'),
          generated: await get('/generated'),
          native: await get('/native'),
        }
        server.kill()
        expect(seen, await new Response(server.stderr).text()).toEqual({
          plain: '200 hello from the bundle',
          dirname: '200 hello from CommonJS',
          meta: '200 hello from an ES module',
          generated: '200 hello from generated code',
          native: '200 Program',
        })
      } finally {
        server.kill()
      }
      // Only what cannot be bundled is there, with what it needs.
      const packages = join(image, 'node_modules')
      expect(existsSync(packages) && readdirSync(packages).sort()).toEqual([
        '.client',
        '@oxc-parser',
        '@oxc-project',
        'by-dirname',
        'by-meta',
        'helper',
        'oxc-parser',
      ])
      expect(said).toContain('by-dirname')
    },
    120_000,
  )
