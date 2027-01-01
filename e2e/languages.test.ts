/**
 * End-to-end: one app that calls Rust and Duoryn functions, built and asked on the machine this runs on. The workflow
 * `platforms.yml` runs it on every system of the table in `packages/fyrqo/src/cli/languages`: an entry is `tried` there
 * only after a run of it was green. Without `FYRQO_DUORYN` or Cargo that language is left out.
 *
 * `FYRQO_PROGRAMS_OUT` writes the program that this machine compiles for linux-x64 into a folder, and
 * `FYRQO_PROGRAMS_IN` calls all those of a folder: they come from machines that can't start them.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compileDuo } from '../packages/fyrqo/src/cli/duo-compiler.ts'
import { buildDuoProgram, unitName } from '../packages/fyrqo/src/cli/duo-program.ts'
import { rust } from '../packages/fyrqo/src/cli/languages/rust.ts'
import { thisSystem } from '../packages/fyrqo/src/cli/languages/systems.ts'
import { CRATE_VERSION, cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { Program } from '../packages/fyrqo/src/serve/program.ts'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { startLocal } from '../scripts/local-server.ts'

const system = thisSystem()
const windows = process.platform === 'win32'
const duoryn = Boolean(process.env.FYRQO_DUORYN)
const cargo = Bun.which(cargoBin()) !== null
const { create, remove } = projects()
const work = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-languages-')))
afterAll(() => {
  remove()
  rmSync(work, { recursive: true, force: true })
})

const SUM = `fn total(cents: List<Int>) -> Result<Int> {
    var sum = 0
    for one in cents { sum += one }
    if sum < 0 { return Err("negative") }
    return Ok(sum)
}
`
// Code that a Rust server compiles too.
const route = (from: string): string => `import { json } from 'fyrqo/server'
import { total } from '${from}'
export const GET = async () => {
  let failed = ''
  try {
    await total([-1])
  } catch (e) {
    failed = (e as Error).message
  }
  return json([String(await total([1250, 399])), failed])
}
`
const ANSWER = ['1649', 'negative']

/** The app with these languages. */
function files(languages: readonly string[]): Record<string, string> {
  return {
    'package.json': '{"name":"shop","private":true,"type":"module"}',
    'src/routes/+page.tsx': 'export default () => <h1>Shop</h1>\n',
    ...(languages.includes('duo') && {
      'src/lib/sum.duo': SUM,
      'src/routes/api/duo/+server.ts': route('duo:lib/sum'),
    }),
    ...(languages.includes('rust') && {
      'server/Cargo.toml': `[package]
name = "app-server"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { version = "${CRATE_VERSION}", default-features = false }

[workspace]
`,
      'server/src/lib.rs': `#[fyrqo::export]
pub fn total(cents: Vec<i64>) -> fyrqo::Result<i64> {
    let sum: i64 = cents.iter().sum();
    if sum < 0 { return Err(fyrqo::error(400, "negative")); }
    Ok(sum)
}
`,
      'src/routes/api/rust/+server.ts': route('rust:app-server'),
    }),
  }
}

/** Builds the app and moves its output away from the project. Returns the folder, and the lines about the functions. */
function output(
  name: string,
  app: Record<string, string>,
  adapter: string,
  more: string[] = [],
): { dist: string; lines: string[]; said: string } {
  const config = `${adapter ? `import { ${adapter}Adapter } from 'fyrqo/adapters/${adapter === 'awsLambda' ? 'aws-lambda' : adapter}'\n` : ''}export default {
  ${adapter ? `adapter: ${adapter}Adapter(),` : ''}
  rust: { targetDir: ${JSON.stringify(join(work, 'target'))} },
}\n`
  const root = linkFyrqo(create({ ...app, 'fyrqo.config.ts': config }), { typescript: true })
  const built = Bun.spawnSync(
    [process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', 'build', ...more],
    { cwd: root, stdout: 'pipe', stderr: 'pipe' },
  )
  const said = `${built.stdout}${built.stderr}`
  expect(built.exitCode, said).toBe(0)
  const dist = join(work, name)
  cpSync(join(root, 'dist'), dist, { recursive: true })
  if (existsSync(join(root, '.netlify')))
    cpSync(join(root, '.netlify'), join(dist, '.netlify'), { recursive: true })
  const lines = said.split('\n').filter((line) => /^\s*(?:rust:|lib\/)\S+: /.test(line))
  console.log(`${name} on ${system}: ${lines.map((line) => line.trim()).join(', ')}`)
  return { dist, lines, said }
}

const node = Bun.which('node')
const deno = Bun.which('deno')
const both = [...(duoryn ? ['duo'] : []), ...(cargo ? ['rust'] : [])]

const serve = (dist: string, command: string[]) =>
  startLocal(
    command[0] ?? '',
    (port) =>
      Bun.spawn(command, {
        cwd: dist,
        env: { ...process.env, PORT: String(port), FYRQO_WORKERS: '1' },
        stdout: 'ignore',
        stderr: 'inherit',
      }),
    '/',
  )

/** Asks each language's route of a server. */
async function asked(dist: string, command: string[], languages: readonly string[]) {
  const server = await serve(dist, command)
  try {
    for (const language of languages) {
      const answer = await fetch(`${server.origin}/api/${language}`)
      expect([language, answer.status, await answer.json()]).toEqual([language, 200, ANSWER])
    }
  } finally {
    server.proc.kill()
    await server.proc.exited
  }
}

test.skipIf(!process.env.FYRQO_SYSTEM_IS)('this machine is the one the job is for', () => {
  expect(String(system)).toBe(process.env.FYRQO_SYSTEM_IS ?? '')
  expect(both).toEqual(['duo', 'rust'])
})

describe.skipIf(both.length === 0)('functions of other languages', () => {
  for (const [name, adapter, command] of [
    ['bun', '', [process.execPath, 'index.js']],
    ['node', 'node', node && [node, 'node/index.js']],
    ['deno', 'deno', deno && [deno, 'run', '-A', '--unstable-net', 'deno/server.js']],
  ] as const)
    test.skipIf(!command)(
      `answer on ${name}`,
      async () => {
        const { dist, lines } = output(name, files(both), adapter)
        expect(lines).toHaveLength(both.length)
        await asked(dist, [...(command ?? [])], both)
      },
      1_200_000,
    )

  // Their hosts start the function in Node, on linux-x64: only a machine like that can call what is built for them.
  for (const [name, adapter, call] of [
    [
      'AWS Lambda',
      'awsLambda',
      `const { handler } = await import('./lambda/index.mjs')
const ask = async (path) => (await handler({ rawPath: path, rawQueryString: '', headers: { host: 'x.dev' }, requestContext: { http: { method: 'GET' } } }, {})).body`,
    ],
    [
      'Netlify',
      'netlify',
      `import { readdirSync } from 'node:fs'
const file = readdirSync('.netlify', { recursive: true }).find((f) => /functions-internal.*\\.mjs$/.test(f))
const { default: handler } = await import('./.netlify/' + file)
const ask = async (path) => (await handler(new Request('http://x.dev' + path), { waitUntil() {} })).text()`,
    ],
  ] as const)
    test.skipIf(!node || system !== 'linux-x64')(
      `answer in a function of ${name}`,
      () => {
        const { dist } = output(name, files(both), adapter)
        const code = `${call}\nfor (const path of ${JSON.stringify(both)}) console.log(await ask('/api/' + path))\nprocess.exit(0)`
        const run = Bun.spawnSync([node ?? '', '--input-type=module', '-e', code], { cwd: dist })
        expect(run.stdout.toString().trim().split('\n'), run.stderr.toString()).toEqual(
          both.map(() => JSON.stringify(ANSWER)),
        )
      },
      1_200_000,
    )

  const program = system?.startsWith('linux-')
  test.skipIf(!duoryn || !program)(
    'answer in a server in Duoryn and beside it',
    async () => {
      const { dist, said } = output('duoryn', files(both), '', ['--runtime', 'duoryn'])
      expect(said).toContain('server in Duoryn')
      expect(existsSync(join(dist, 'server', 'app'))).toBe(true)
      // With Rust in the app no Bun runs beside the program: a Rust server starts it.
      const start = cargo ? [join(dist, 'server', 'app')] : [process.execPath, 'index.js']
      await asked(dist, start, both)
    },
    1_200_000,
  )

  test.skipIf(!cargo)(
    'answer in a Rust server',
    async () => {
      const { dist, lines } = output('rust', files(both), '', ['--runtime', 'rust'])
      const app = join(dist, 'server', windows ? 'app.exe' : 'app')
      // Both are a part of the server on every system, so no Bun runs beside it.
      if (duoryn) expect(lines.join()).toContain('lib/sum.duo: compiled into the server')
      expect(existsSync(join(dist, 'server', 'beside.js'))).toBe(false)
      await asked(dist, [app], both)
    },
    2_400_000,
  )
})

/** A server with musl also starts where the C library is another one. */
const FOREIGN = 'linux-x64-musl'
const PAGES = {
  ...files(['rust']),
  'src/routes/made/+page.tsx': `import { total } from 'rust:app-server'
export const prerender = true
export const loader = async () => ({ sum: await total([1250, 399]) })
export default function Made({ data }: { data: { sum: number } }) { return <p>net {data.sum}</p> }
`,
  'src/routes/tea/[kind]/+page.tsx': `import type { PageProps } from 'fyrqo/server'
export const prerender = { entries: () => [{ kind: 'green' }] }
export default function Tea({ params }: PageProps) { return <p>{params.kind} tea</p> }
`,
  'src/routes/kept/+page.tsx': `export const prerender = true
export const revalidate = 3600
export default function Kept() { return <p>kept</p> }
`,
  'src/routes/plans.json/+server.ts': `import { json } from 'fyrqo/server'
export const prerender = true
export const GET = () => json([{ name: 'small', price: 5 }])
`,
}

test.skipIf(system !== 'linux-x64' || !cargo || rust.lacks(FOREIGN, system) !== undefined)(
  'a Rust server for another system makes the prerendered pages at each request',
  async () => {
    const answers: string[][] = []
    for (const more of [[], ['--system', FOREIGN]]) {
      const { dist, said } = output(`pages${more.length}`, PAGES, '', [
        '--runtime',
        'rust',
        ...more,
      ])
      const made = existsSync(join(dist, 'client/made.html'))
      expect(made).toBe(more.length === 0)
      if (!made)
        expect(said).toContain(
          `the server is for ${FOREIGN} and can't be started here. Made at each request, not now: /kept, /made, /plans.json, /tea/[kind]`,
        )
      const server = await serve(dist, [join(dist, 'server/app')])
      try {
        const all: string[] = []
        for (const path of ['/made', '/tea/green', '/kept', '/plans.json']) {
          const answer = await fetch(server.origin + path)
          const text = await answer.text()
          const type = answer.headers.get('content-type')
          all.push(`${path} ${answer.status} ${type} ${/<p>.*?<\/p>|^\[.*/.exec(text)?.[0]}`)
        }
        answers.push(all)
      } finally {
        server.proc.kill()
        await server.proc.exited
      }
    }
    expect(answers[0]?.join('\n')).toContain('/made 200 text/html')
    expect(answers[1]).toEqual(answers[0] ?? [])
  },
  2_400_000,
)

describe('a program for linux-x64', () => {
  const out = process.env.FYRQO_PROGRAMS_OUT
  const from = process.env.FYRQO_PROGRAMS_IN

  test.skipIf(!duoryn || !out)('is compiled on this machine', async () => {
    const root = create(files(['duo']))
    const config = { root, srcDir: join(root, 'src'), workDir: join(root, '.fyrqo') }
    const sum = await compileDuo(config, join(config.srcDir, 'lib/sum.duo'))
    const made = await buildDuoProgram(config, [sum], 5000, 'linux-x64')
    mkdirSync(resolve(out ?? ''), { recursive: true })
    cpSync(made, join(resolve(out ?? ''), `${system}.program`))
  })

  // The jobs on ARM64 start their own: here only what the file is for is read.
  test.skipIf(!duoryn)('is another one for linux-arm64', async () => {
    const root = create(files(['duo']))
    const config = { root, srcDir: join(root, 'src'), workDir: join(root, '.fyrqo') }
    const sum = await compileDuo(config, join(config.srcDir, 'lib/sum.duo'))
    const machine = async (to: 'linux-x64' | 'linux-arm64') =>
      readFileSync(await buildDuoProgram(config, [sum], 5000, to)).readUInt16LE(18)
    // The processor in the head of a program for Linux: 62 is x86-64, 183 is ARM64.
    expect([await machine('linux-x64'), await machine('linux-arm64')]).toEqual([62, 183])
  })

  const all = from ? [...new Bun.Glob('**/*.program').scanSync({ cwd: resolve(from) })] : []
  test.skipIf(!from)('came from another machine', () => expect(all).not.toEqual([]))
  for (const name of all)
    test(`answers when it was compiled on ${name}`, async () => {
      const file = join(resolve(from ?? ''), name)
      // An artifact of a workflow does not keep the mode.
      chmodSync(file, 0o755)
      const program = new Program({ file, language: 'Duoryn', settings: 'duoryn', timeLimit: 5000 })
      try {
        const unit = unitName('lib/sum', 'total')
        expect(await program.call(unit, 'total', [[1250, 399]], 1)).toBe(1649)
        await expect(program.call(unit, 'total', [[-1]], 1)).rejects.toThrow('negative')
      } finally {
        program.close()
      }
    })
})
