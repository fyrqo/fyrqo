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
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compileDuo } from '../packages/fyrqo/src/cli/duo-compiler.ts'
import { buildDuoProgram, unitName } from '../packages/fyrqo/src/cli/duo-program.ts'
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

/** The app with these languages. A Rust server on Windows has no JavaScript beside it for `duo:`. */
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
function output(name: string, languages: readonly string[], adapter: string, more: string[] = []) {
  const config = `${adapter ? `import { ${adapter}Adapter } from 'fyrqo/adapters/${adapter === 'awsLambda' ? 'aws-lambda' : adapter}'\n` : ''}export default {
  ${adapter ? `adapter: ${adapter}Adapter(),` : ''}
  rust: { targetDir: ${JSON.stringify(join(work, 'target'))} },
}\n`
  const root = linkFyrqo(create({ ...files(languages), 'fyrqo.config.ts': config }))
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
  return { dist, lines }
}

const node = Bun.which('node')
const deno = Bun.which('deno')
const both = [...(duoryn ? ['duo'] : []), ...(cargo ? ['rust'] : [])]

/** Asks each language's route of a server. */
async function asked(dist: string, command: string[], languages: readonly string[]) {
  const server = await startLocal(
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
        const { dist, lines } = output(name, both, adapter)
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
        const { dist } = output(name, both, adapter)
        const code = `${call}\nfor (const path of ${JSON.stringify(both)}) console.log(await ask('/api/' + path))\nprocess.exit(0)`
        const run = Bun.spawnSync([node ?? '', '--input-type=module', '-e', code], { cwd: dist })
        expect(run.stdout.toString().trim().split('\n'), run.stderr.toString()).toEqual(
          both.map(() => JSON.stringify(ANSWER)),
        )
      },
      1_200_000,
    )

  test.skipIf(!cargo)(
    'answer in a Rust server',
    async () => {
      const languages = both.filter((language) => language === 'rust' || !windows)
      const { dist } = output('rust', languages, '', ['--runtime', 'rust'])
      const app = join(dist, 'server', windows ? 'app.exe' : 'app')
      await asked(dist, [app], languages)
    },
    2_400_000,
  )
})

describe('a program for linux-x64', () => {
  const out = process.env.FYRQO_PROGRAMS_OUT
  const from = process.env.FYRQO_PROGRAMS_IN

  test.skipIf(!duoryn || !out)('is compiled on this machine', async () => {
    const root = create(files(['duo']))
    const config = { root, srcDir: join(root, 'src'), workDir: join(root, '.fyrqo') }
    const sum = await compileDuo(config, join(config.srcDir, 'lib/sum.duo'))
    const made = await buildDuoProgram(config, [sum], 5000)
    mkdirSync(resolve(out ?? ''), { recursive: true })
    cpSync(made, join(resolve(out ?? ''), `${system}.program`))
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
