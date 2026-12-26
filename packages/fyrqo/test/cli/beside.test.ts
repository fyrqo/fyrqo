import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BESIDE_SOCKET_ENV } from '#config/defaults-beside'
import { frames } from '#serve/beside'
import { HEAD, Reader, Writer } from '#serve/beside-values'
import { besideNotes, buildBeside, staysBeside } from '../../src/cli/beside.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { checkPortable } from '../../src/cli/rust.ts'
import { compileRustApp } from '../../src/compiler/rust/index.ts'
import { CALL, writeHead } from '../serve/beside-program.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const ROUTE = `import { json } from 'fyrqo/server'
import { page } from '../../../lib/page.ts'
export const GET = async (ctx) => json(await page(ctx.params.t))
`

async function app(files: Record<string, string>, config = 'export default {}') {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-beside-cli-'))
  roots.push(root)
  const all = {
    'package.json': '{"type":"module"}',
    'fyrqo.config.ts': config,
    'node_modules/shout/package.json': '{"name":"shout","version":"1.0.0","main":"index.js"}',
    'node_modules/shout/index.js':
      'let mark = "!"\nexports.setMark = (m) => { mark = m }\nexports.shout = (t) => process.env.NODE_ENV + t.toUpperCase() + mark',
    'src/routes/api/x/+server.ts': ROUTE,
    ...files,
  }
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return loadConfig(root, 'production', { runtime: 'rust' })
}

const count = (n: number): Buffer => Buffer.from(Uint32Array.of(n).buffer)

/** The bytes of a value, without the head of a frame. */
function bytesOf(value: unknown): Buffer {
  const out = new Writer()
  out.begin(0)
  out.whole(value)
  return Buffer.from(out.bytes.subarray(HEAD, out.at))
}

/** Runs a built `beside.js` as the Rust server does: sends the frames, and gives the first `count` that come back. */
async function talk(file: string, sent: Buffer[], count: number): Promise<Buffer[]> {
  const unix = join(dirname(file), 'test.sock')
  const { promise, resolve } = Promise.withResolvers<void>()
  const answers: Buffer[] = []
  const receive = frames((_, payload) => {
    // The first frame says that it is ready.
    if (payload.length && answers.length < count) answers.push(Buffer.from(payload))
    if (answers.length === count) resolve()
  })
  const server = Bun.listen({
    unix,
    socket: {
      open(socket) {
        for (const frame of sent) socket.write(frame)
      },
      data: (_, chunk) => receive(chunk),
    },
  })
  const proc = Bun.spawn([process.execPath, file], {
    env: { ...process.env, [BESIDE_SOCKET_ENV]: unix },
    stdin: 'pipe',
    stderr: 'pipe',
  })
  try {
    const ended = proc.exited.then(async () => {
      throw new Error(await new Response(proc.stderr).text())
    })
    await Promise.race([promise, ended])
    return answers
  } finally {
    proc.kill()
    server.stop(true)
  }
}

/** The first frame of a request for /api/x, whose handler stays. */
function asking(method: string): Buffer {
  const out = new Writer()
  out.begin(CALL)
  writeHead(out, `src/routes/api/x/+server.ts#${method}`, { url: 'http://acme.test/api/x' })
  out.end()
  return Buffer.from(out.bytes.subarray(0, out.at))
}

/** What each call answers. An answer begins with how it went: 0 for a value. */
async function run(file: string, calls: [id: string, ...args: unknown[]][]): Promise<unknown[]> {
  const sent = calls.map(([id, ...args], i) => {
    const name = Buffer.from(id)
    const values = args.map(bytesOf)
    const call = Buffer.concat([count(name.length), name, count(args.length), ...values])
    return Buffer.concat([count(call.length), count(i + 1), call])
  })
  const answers = await talk(file, sent, calls.length)
  return answers.map((a) => (a[0] ? 'failed' : new Reader(a.subarray(1)).value()))
}

const PAGE = `import { setMark, shout } from 'shout'
import { bracket, never } from './text.ts'
setMark('?')
export const page = async (t: string) => ({ html: bracket(shout(t)), n: never })
const local = (t: string) => bracket(shout(t))
export const both = async (t: string) => local(t)
`
const TEXT = `export const bracket = (t: string): string => \`[\${t}]\`
export const never = 1
`

describe('the JavaScript beside a Rust server', () => {
  test('is bundled with its packages, and gives what the app would', async () => {
    const config = await app({ 'src/lib/page.ts': PAGE, 'src/lib/text.ts': TEXT })
    const { staying } = await compileRustApp({
      root: config.root,
      srcDir: config.srcDir,
      beside: true,
    })
    expect(besideNotes(config.root, staying)).toEqual([
      "2 pieces of code can't be compiled and stay JavaScript, which Bun runs beside the server:",
      '  src/lib/page.ts:5 local(): `shout` comes from "shout".',
      '  src/lib/page.ts:4 shout(t): `shout` comes from "shout".',
    ])
    await buildBeside(config, staying, () => {})
    const file = join(config.outDir, 'server', 'beside.js')
    expect(existsSync(file)).toBe(true)
    const ids = [...(staying?.units.values() ?? [])].flat().map((u) => u.id)
    expect(ids.sort()).toEqual(['src/lib/page.ts#0', 'src/lib/page.ts#local'])
    expect(
      await run(file, [
        ['src/lib/page.ts#0', 'a'],
        ['src/lib/page.ts#local', 'b'],
      ]),
    ).toEqual(['productionA?', '[productionB?]'])
    // The next build has nothing for it.
    await buildBeside(config, undefined, () => {})
    expect(existsSync(file)).toBe(false)
  })

  test('has the handlers that stay as a whole', async () => {
    const config = await app({
      'node_modules/shout/index.js':
        'exports.answer = async (request) => new Response(new URL(request.url).pathname + "!", { headers: { "x-by": "shout" } })',
      'src/routes/api/x/+server.ts': `import { answer } from 'shout'
export const GET = (ctx) => answer(ctx.request)
export const POST = () => new Response('compiled')
`,
    })
    const { root, srcDir } = config
    const { staying } = await compileRustApp({ root, srcDir, beside: true })
    const [first, ...pieces] = besideNotes(root, staying)
    expect(first).toStartWith('1 piece of code')
    expect(pieces).toEqual([expect.stringContaining('src/routes/api/x/+server.ts:2 GET: ')])
    await buildBeside(config, staying, () => {})

    const file = join(config.outDir, 'server', 'beside.js')
    const [answer = Buffer.alloc(0)] = await talk(file, [asking('GET')], 1)
    // An answer (0) that is a response (4).
    expect([...answer.subarray(0, 2)]).toEqual([0, 4])
    for (const part of ['x-by', 'shout', 'text/plain;charset=UTF-8', '/api/x!'])
      expect(answer.toString()).toContain(part)
  })

  test('calls the functions of `.duo` files', async () => {
    const compiler = JSON.stringify(join(import.meta.dir, 'fixtures/duoryn.mjs'))
    const page =
      "import { total } from 'duo:prices'\nexport const page = async (n: number) => total(n, 2)"
    const config = await app(
      {
        'src/lib/page.ts': page,
        'src/prices.duo': 'fn total(a: Int, b: Int) -> Int { return a + b }',
      },
      `export default { duoryn: { compiler: ${compiler} } }`,
    )
    const { root, srcDir } = config
    const { staying } = await compileRustApp({ root, srcDir, beside: true })
    expect(besideNotes(root, staying)[1]).toContain(
      '`total` is a Duoryn function, of "duo:prices".',
    )
    await buildBeside(config, staying, () => {})
    const [unit] = [...(staying?.units.values() ?? [])].flat()
    expect(await run(join(config.outDir, 'server/beside.js'), [[unit?.id ?? '', 3]])).toEqual([5])
  })

  test('has the handlers that call the functions of `.duo` files', async () => {
    const compiler = JSON.stringify(join(import.meta.dir, 'fixtures/duoryn.mjs'))
    const config = await app(
      {
        'node_modules/shout/index.js':
          'exports.answer = async (request, n) => new Response(new URL(request.url).pathname + n)',
        'src/routes/api/x/+server.ts': `import { total } from 'duo:prices'
import { answer } from 'shout'
export const GET = async (ctx) => answer(ctx.request, await total(3, 2))
`,
        'src/prices.duo': 'fn total(a: Int, b: Int) -> Int { return a + b }',
      },
      `export default { duoryn: { compiler: ${compiler} } }`,
    )
    const { root, srcDir } = config
    const { staying } = await compileRustApp({ root, srcDir, beside: true })
    expect(besideNotes(root, staying)).toEqual([
      expect.stringContaining('1 piece of code'),
      expect.stringContaining('src/routes/api/x/+server.ts:3 GET: '),
    ])
    await buildBeside(config, staying, () => {})
    const file = join(config.outDir, 'server', 'beside.js')
    const [answer = Buffer.alloc(0)] = await talk(file, [asking('GET')], 1)
    expect([...answer.subarray(0, 2)]).toEqual([0, 4])
    expect(answer.toString()).toEndWith('/api/x5')
  })

  test('has no place in every build, and the build says why', async () => {
    const files = { 'src/lib/page.ts': PAGE, 'src/lib/text.ts': TEXT }
    const refuse = await app(files, "export default { backend: { javascript: 'refuse' } }")
    expect(staysBeside(refuse)).toBe(false)
    const problem = await checkPortable(refuse)
    expect(problem).toContain('src/lib/page.ts:3')
    expect(problem).toContain("It can't stay JavaScript either: `backend.javascript: 'refuse'`")
    const notes: string[] = []
    const beside = await app(files)
    expect(await checkPortable(beside, process.env, false, (m) => notes.push(m))).toBeNull()
    expect(notes[0]).toContain('2 pieces of code')
    // An app that runs as TypeScript asks whether all of it compiles.
    const ts = { ...beside, portable: true, backend: { ...beside.backend, runtime: 'ts' as const } }
    const strict = await checkPortable(ts)
    expect(strict).toContain('src/lib/page.ts:3')
    expect(strict).not.toContain("can't stay")
    const tauri = { ...beside, adapter: { name: 'fyrqo/tauri', build: async () => {} } }
    expect(await checkPortable(tauri)).toContain('a desktop or mobile app')
  })
})
