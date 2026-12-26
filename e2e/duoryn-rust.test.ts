/**
 * End-to-end: functions of `.duo` files that are a part of a Rust program: a server, a Rust Worker as Cloudflare calls
 * it, and what a Tauri app has instead of a server. Each has to give what the module gives in this engine. Without
 * `FYRQO_DUORYN` all of it is skipped. `e2e/random-wasm.test.ts` has the translation itself.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cloudflareAdapter } from '../packages/fyrqo/src/adapters/cloudflare/index.ts'
import { cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { startLocal } from '../scripts/local-server.ts'
import { ensureTools, wranglerDev } from './runtimes/tools.ts'

const repo = join(import.meta.dir, '..')
const { create, remove } = projects()
afterAll(remove)
const cargo = process.env.FYRQO_DUORYN ? Bun.which(cargoBin()) : null
const bindgen =
  Bun.which('wasm-bindgen') !== null || existsSync(join(homedir(), '.cargo/bin/wasm-bindgen'))

const FILES = {
  'package.json': '{"name":"inside","private":true,"type":"module"}',
  'src/routes/+page.tsx': 'export default () => <h1>Inside</h1>\n',
  'src/lib/calc.duo': `use crypto

record Line { name: Text, cents: Int, tags: List<Text> = [] }

fn add(a: Int, b: Int) -> Int { return a + b }
fn lines(n: Int) -> List<Line> {
    var all = emptyList<Line>()
    for i in 0..n { all.push(Line { name: "é 𝄞 " + intText(i), cents: i * 7 }) }
    return all
}
fn sum(all: List<Line>) -> Int { var n = 0  for one in all { n += one.cents }  return n }
fn hash(text: Text) -> Text { return hexText(crypto.sha256(text.asBytes())) }
fn primes(most: Int) -> Int {
    var n = 0
    for i in 2..most {
        var d = 2
        var prime = true
        while d * d <= i { if i % d == 0 { prime = false  break }  d += 1 }
        if prime { n += 1 }
    }
    return n
}
fn at(i: Int) -> Int { let all = [1, 2]  return all[i] }
fn no(why: Text) -> Result<Int> { return Err(why) }
fn deep(n: Int) -> Int { if n == 0 { return 0 }  return deep(n - 1) + 1 }
fn quits(status: Int) -> Int uses console { exitProgram(status)  return 1 }
fn says(text: Text) -> Text uses console { print("said " + text)  eprint("warned " + text)  return text }
fn waits(millis: Int) -> Int uses clock { sleepMillis(millis)  return millis }
fn forever(from: Int) -> Int { var i = from  while i > 0 { i = i % 1000 + 1 }  return i }
fn now() -> Int uses clock { return unixMillis() }
`,
  'src/routes/api/calls/+server.ts': `import { json } from 'fyrqo/server'
import { add, at, deep, hash, lines, no, primes, quits, says, sum } from 'duo:lib/calc'
export const GET = async () => {
  let all: unknown[] = [
    await add(2, 3),
    await sum(await lines(300)),
    (await lines(2))[1],
    await hash(''),
    await hash('é'.repeat(500)),
    await primes(5000),
    await at(1),
    await deep(100),
    await says('hello'),
  ]
${['at(7)', "no('not today')", 'quits(3)']
  .map(
    (call) => `  try { await ${call} } catch (e) { all = [...all, [e.name, e.message, e.failed]] }`,
  )
  .join('\n')}
  return json(all)
}
`,
  'src/routes/api/deep/+server.ts': `import { json } from 'fyrqo/server'
import { add, deep } from 'duo:lib/calc'
export const GET = async () => {
  try { return json(await deep(100000000)) } catch (e) { return json([e.failed, await add(1, 1)]) }
}
`,
  'src/routes/api/now/+server.ts': `import { json } from 'fyrqo/server'
import { now } from 'duo:lib/calc'
export const GET = async () => json(await now())
`,
}
/** What a host with threads can do besides. */
const SERVER = {
  'src/routes/api/add/+server.ts': `import { json } from 'fyrqo/server'
import { add } from 'duo:lib/calc'
export const GET = async ({ url }: { url: URL }) => json(await add(Number(url.searchParams.get('n')), 1))
`,
  'src/routes/api/waits/+server.ts': `import { json } from 'fyrqo/server'
import { waits } from 'duo:lib/calc'
export const GET = async ({ url }: { url: URL }) => {
  try { return json(await waits(Number(url.searchParams.get('n')))) } catch (e) { return json(e.message) }
}
`,
  'src/routes/api/forever/+server.ts': `import { json } from 'fyrqo/server'
import { forever } from 'duo:lib/calc'
export const GET = async () => {
  try { return json(await forever(1)) } catch (e) { return json(e.message) }
}
`,
  // The same file has a function that only a program of its own can run.
  'src/lib/mixed.duo': `fn half(n: Int) -> Int { return n / 2 }
fn home() -> Text uses env { match environment("HOME") { Ok(home) { return home } Err(_why) { return "none" } } }
`,
  'src/routes/api/mixed/+server.ts': `import { json } from 'fyrqo/server'
import { half, home } from 'duo:lib/mixed'
export const GET = async () => json([await half(9), await home()])
`,
}

const DIGESTS = ['', 'é'.repeat(500)].map((text) =>
  new Bun.CryptoHasher('sha256').update(text).digest('hex'),
)
const ANSWER = [
  5,
  (300 * 299 * 7) / 2,
  { name: 'é 𝄞 1', cents: 7, tags: [] },
  ...DIGESTS,
  669,
  2,
  100,
  'hello',
  ['DuorynError', expect.stringMatching(/calc\.duo:\d+: list index 7 outside range/), true],
  ['DuorynError', 'not today', false],
  ['DuorynError', expect.stringContaining('3'), true],
]

/** Builds an app, and gives its folder and what the build said. */
function build(files: Record<string, string>): { root: string; said: string } {
  const root = linkFyrqo(create({ ...FILES, ...files }), { typescript: true })
  // The versions of this repository, so that the wasm-bindgen CI installs is the one the crates ask for.
  mkdirSync(join(root, '.fyrqo/rust-worker'), { recursive: true })
  copyFileSync(join(repo, 'Cargo.lock'), join(root, '.fyrqo/rust-worker/Cargo.lock'))
  const built = Bun.spawnSync([process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', 'build'], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const said = `${built.stdout}${built.stderr}`
  expect(built.exitCode, said).toBe(0)
  return { root, said }
}

describe.skipIf(!cargo)('a Rust server', () => {
  let app: { root: string; said: string }
  let server: Awaited<ReturnType<typeof startLocal<Bun.Subprocess<'ignore', 'pipe', 'pipe'>>>>
  let printed: Promise<string>
  const ask = async (path: string): Promise<unknown> =>
    (await fetch(`${server.origin}/api/${path}`)).json()

  beforeAll(async () => {
    app = build({
      ...SERVER,
      'fyrqo.config.ts': `export default { backend: { runtime: 'rust' }, duoryn: { timeLimit: 1500, processes: 3 } }`,
    })
    server = await startLocal(
      'rust',
      (port) =>
        Bun.spawn([join(app.root, 'dist/server/app')], {
          cwd: join(app.root, 'dist'),
          env: { PORT: String(port), HOME: '/home/of-the-server' },
          stdout: 'pipe',
          stderr: 'pipe',
        }),
      '/api/now',
    )
    printed = Promise.all(
      [server.proc.stdout, server.proc.stderr].map((stream) => new Response(stream).text()),
    ).then((all) => all.join(''))
  }, 900_000)
  afterAll(() => server?.proc.kill())

  test('has the functions in itself, and says so', () => {
    expect(app.said).toContain('lib/calc.duo: compiled into the server')
    expect(app.said).not.toContain('lib/calc.duo: program')
    expect(app.said).not.toContain('not portable')
  })

  test('answers as every other form', async () => {
    expect(await ask('calls')).toEqual(ANSWER)
    expect(await ask('deep')).toEqual([true, 2])
    expect(Math.abs(Number(await ask('now')) - Date.now())).toBeLessThan(5000)
  })

  test('has a program for the functions that need one, beside those that do not', async () => {
    if (process.platform !== 'linux' || process.arch !== 'x64') return
    expect(readdirSync(join(app.root, 'dist/server'))).toContain('fyrqo-duoryn')
    expect(await ask('mixed')).toEqual([4, '/home/of-the-server'])
  })

  test('answers other requests while functions wait or never end', async () => {
    const begun = performance.now()
    const long = Array.from({ length: 3 }, () => ask('forever'))
    // More than there may be at once: it has its turn when one of them is stopped.
    const waits = ask('waits?n=20')
    await Bun.sleep(100)
    const quick = Array.from({ length: 300 }, (_, n) => ask(`add?n=${n}`))
    expect(await Promise.all(quick)).toEqual(Array.from({ length: 300 }, (_, n) => n + 1))
    expect(performance.now() - begun).toBeLessThan(1400)
    for (const message of await Promise.all(long))
      expect(message).toMatch(/forever did not end within 1500 ms.*duoryn\.timeLimit/)
    expect(await waits).toBe(20)
    expect(await ask('waits?n=60000')).toMatch(/waits did not end within 1500 ms/)
  })

  test('ends a function whose visitor has left, so that others have its place', async () => {
    const leave = AbortSignal.timeout(100)
    const left = ['forever', 'forever', 'waits?n=1400'].map((path) =>
      fetch(`${server.origin}/api/${path}`, { signal: leave }).catch(() => 'left'),
    )
    expect(await Promise.all(left)).toEqual(['left', 'left', 'left'])
    const begun = performance.now()
    expect(await ask('waits?n=20')).toBe(20)
    expect(performance.now() - begun).toBeLessThan(800)
  })

  test('shows what a function prints, once, also when the call began twice', async () => {
    await server.proc.kill()
    const lines = (await printed).split('\n').filter((line) => /said|warned/.test(line))
    expect(lines.sort()).toEqual(['said hello', 'warned hello'])
  })
})

test.skipIf(!cargo || !bindgen)(
  'a Rust Worker has them too',
  async () => {
    const { root, said } = build({
      'fyrqo.config.ts': `import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
export default { adapter: cloudflareAdapter(), backend: { runtime: 'rust' } }`,
    })
    expect(said).toContain('lib/calc.duo: compiled into the server')
    ensureTools()
    const dist = join(root, 'dist')
    const worker = await startLocal(
      'workerd',
      (port) =>
        Bun.spawn(wranglerDev(dist, port), {
          cwd: dist,
          env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
          stdout: 'ignore',
          stderr: 'ignore',
        }),
      '/api/now',
      { wait: 60_000 },
    )
    const ask = async (path: string): Promise<unknown> =>
      (await fetch(`${worker.origin}/api/${path}`)).json()
    try {
      expect(await ask('calls')).toEqual(ANSWER)
      expect(await ask('deep')).toEqual([true, 2])
      expect(Math.abs(Number(await ask('now')) - Date.now())).toBeLessThan(5000)
    } finally {
      worker.proc.kill()
      await worker.proc.exited
    }
  },
  900_000,
)

test.skipIf(!cargo)(
  'a Tauri app has them too',
  async () => {
    const { root, said } = build({
      'fyrqo.config.ts': `import { tauri } from 'fyrqo/tauri'
export default { adapter: tauri(), backend: { runtime: 'rust' } }`,
    })
    expect(said).toContain('lib/calc.duo: compiled into the server')
    const crate = (name: string): string => JSON.stringify(join(repo, 'crates', name))
    // What `src-tauri` does, without its window.
    const shell = create({
      'Cargo.toml': `[package]
name = "duoryn-in-tauri"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { path = ${crate('fyrqo')} }
fyrqo-server = { path = ${crate('fyrqo-server')} }
fyrqo-tauri = { path = ${crate('fyrqo-tauri')} }
http = "1"
tokio = { version = "1", features = ["full"] }

[workspace]
`,
      'src/main.rs': `#[path = ${JSON.stringify(join(root, 'dist/tauri/app.rs'))}]
mod app;

#[tokio::main]
async fn main() {
    let options = fyrqo_server::ServeOptions::from_json("{}").unwrap();
    let handler = fyrqo_tauri::Handler::new(std::sync::Arc::new(app::app().build().unwrap()), options);
    for path in ["calls", "deep"] {
        let request = http::Request::builder().uri(format!("fyrqo://localhost/api/{path}")).body(Vec::new()).unwrap();
        println!("answer {}", String::from_utf8(handler.respond(request).await.into_body()).unwrap());
    }
}
`,
    })
    copyFileSync(join(repo, 'Cargo.lock'), join(shell, 'Cargo.lock'))
    const target = join(homedir(), '.cache/fyrqo/cargo-target')
    const run = Bun.spawnSync([cargo ?? '', 'run', '-q', '--target-dir', target], {
      cwd: shell,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(run.exitCode, run.stderr.toString()).toBe(0)
    const answers = run.stdout
      .toString()
      .split('\n')
      .flatMap((line) => (line.startsWith('answer ') ? [JSON.parse(line.slice(7))] : []))
    expect(answers).toEqual([ANSWER, [true, 2]])
  },
  900_000,
)
