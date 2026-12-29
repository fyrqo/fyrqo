/**
 * `fyrqo dev` on a scratch app: static files survive build errors, the last good page stays available, and
 * fixing the file brings everything back.
 */
import { afterAll, expect, test } from 'bun:test'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { residentBytes } from '../scripts/soak.ts'

const root = join(import.meta.dir, '..')
const app = mkdtempSync(join(tmpdir(), 'fyrqo-dev-'))
cpSync(join(root, 'packages', 'create-fyrqo', 'template'), app, { recursive: true })
writeFileSync(join(app, 'package.json'), '{"type":"module","private":true}')
// The workspace's packages, as if installed.
const installed = join(root, 'examples', 'basic', 'node_modules')
mkdirSync(join(app, 'node_modules'))
for (const name of readdirSync(installed))
  symlinkSync(join(installed, name), join(app, 'node_modules', name), 'dir')
symlinkSync(
  join(root, 'node_modules', 'typescript'),
  join(app, 'node_modules', 'typescript'),
  'dir',
)
// The browser draws it, so no server in Duoryn does.
mkdirSync(join(app, 'src', 'routes', 'plain'))
writeFileSync(
  join(app, 'src', 'routes', 'plain', '+page.tsx'),
  'export const ssr = false\nexport default function Plain() {\n  return <p>plain</p>\n}\n',
)
// The program of a built server gives out the copies of it, so this one is not said to stay JavaScript.
mkdirSync(join(app, 'src', 'routes', 'kept'))
writeFileSync(
  join(app, 'src', 'routes', 'kept', '+page.tsx'),
  'export const revalidate = 60\nexport default () => <p>kept</p>\n',
)
const port = 4996
const origin = `http://localhost:${port}`
const proc = Bun.spawn(
  ['bun', join(root, 'packages', 'fyrqo', 'bin', 'fyrqo.ts'), 'dev', '--port', String(port)],
  {
    cwd: app,
    stdout: 'pipe',
    stderr: 'ignore',
  },
)
afterAll(async () => {
  proc.kill()
  await reading
  rmSync(app, { recursive: true, force: true })
})

let said = ''
const reading = (async () => {
  for await (const part of proc.stdout.pipeThrough(new TextDecoderStream())) said += part
})()

const page = () => fetch(`${origin}/`, { headers: { accept: 'text/html' } })
async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check().catch(() => false)) return
    await Bun.sleep(100)
  }
  throw new Error('timed out')
}

test('favicon and static files keep loading through a build error', async () => {
  await until(async () => (await page()).status === 200)
  const icon = async () => {
    const r = await fetch(`${origin}/favicon.svg`)
    return [r.status, r.headers.get('content-type')]
  }
  expect(await icon()).toEqual([200, 'image/svg+xml'])

  const file = join(app, 'src', 'routes', '+page.tsx')
  const good = await Bun.file(file).text()
  const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/__fyrqo/reload`)
  const failure = new Promise<string>((resolve) => {
    socket.onmessage = (e) => resolve(String(e.data))
  })
  await until(async () => socket.readyState === 1)
  writeFileSync(file, `${good}\nexport const broken = (`)
  expect(await failure).toContain('"type":"error"')
  socket.close()
  expect((await page()).status).toBe(200)
  expect(await icon()).toEqual([200, 'image/svg+xml'])
  writeFileSync(file, good)
  await until(async () => builds().length === 2)
  expect(await icon()).toEqual([200, 'image/svg+xml'])
  expect(builds()).toHaveLength(2)
})

const builds = () =>
  readdirSync(join(app, '.fyrqo', 'dev', String(proc.pid))).filter((name) => /^\d+$/.test(name))

test('what a compiled target has no form for is said once', async () => {
  const file = join(app, 'src', 'routes', '+page.tsx')
  const good = await Bun.file(file).text()
  const note = 'stays JavaScript on Rust: '
  const loader = "\nexport const loader = () => ({ at: eval('1') })\n"
  const late = join(app, 'src', 'routes', 'late')
  try {
    // `/plain` is what the first check has to say.
    await until(async () => said.includes('stays JavaScript: 1 on Duoryn (`fyrqo check --targets`'))
    expect(said).not.toContain(note)
    writeFileSync(file, good + loader)
    await until(async () => said.includes(note) && said.includes('stays JavaScript on Duoryn: /: '))
    // The same code further down is known. That of the new route is not.
    mkdirSync(late)
    writeFileSync(join(late, '+server.ts'), "export const GET = () => new Response(eval('1'))\n")
    writeFileSync(file, `\n\n${good}${loader}`)
    const ofRust = () => said.split('\n').filter((line) => line.includes(note))
    await until(async () => ofRust().some((line) => line.includes('late')))
    expect(ofRust().filter((line) => !line.includes('late'))).toHaveLength(1)
  } finally {
    rmSync(late, { recursive: true, force: true })
    writeFileSync(file, good)
    await until(async () => (await fetch(`${origin}/late`)).status === 404)
  }
}, 60_000)

test('CSS edits update the manifest without another JS build', async () => {
  const file = join(app, 'src', 'app.css')
  const before = builds()
  const css = await Bun.file(file).text()
  const old = await (await page()).text()
  try {
    writeFileSync(file, `${css}\nbody{--sentinel:changed}`)
    await until(async () => (await (await page()).text()) !== old)
    expect(builds()).toEqual(before)
  } finally {
    writeFileSync(file, css)
  }
})

test.if(process.platform === 'linux')(
  'dev memory settles over repeated page edits',
  async () => {
    const file = join(app, 'src', 'routes', '+page.tsx')
    const original = await Bun.file(file).text()
    const samples: number[] = []
    try {
      for (let i = 1; i <= 320; i++) {
        const title = `Edit ${i}`
        writeFileSync(file, original.replace('Welcome to Fyrqo', title))
        await until(async () => (await (await page()).text()).includes(`<h1>${title}</h1>`))
        if (i >= 100 && i % 10 === 0) samples.push(residentBytes(proc.pid))
      }
      // Compare the low water marks after warm-up, allowing for Bun's heap growth and GC cadence.
      // With the module cache retaining each bundle these windows were over 250 MiB apart.
      const growth = Math.min(...samples.slice(-7)) - Math.min(...samples.slice(0, 7))
      expect(
        growth,
        `Resident MiB by ten edits: ${samples.map((n) => Math.round(n / 2 ** 20))}`,
      ).toBeLessThan(128 * 1024 * 1024)
      expect(builds()).toHaveLength(2)
    } finally {
      writeFileSync(file, original)
    }
  },
  240_000,
)

test("a work folder inside the sources: an edit rebuilds once, and the build's own files never do", async () => {
  // `workDir` under `srcDir` with an ordinary name: each build writes JavaScript into a watched folder.
  const inSrc = mkdtempSync(join(tmpdir(), 'fyrqo-dev-'))
  cpSync(join(root, 'packages', 'create-fyrqo', 'template'), inSrc, { recursive: true })
  writeFileSync(join(inSrc, 'package.json'), '{"type":"module","private":true}')
  symlinkSync(join(root, 'examples', 'basic', 'node_modules'), join(inSrc, 'node_modules'), 'dir')
  writeFileSync(
    join(inSrc, 'fyrqo.config.ts'),
    "export default { workDir: 'src/generated-work', app: { navigation: 'client' } }",
  )
  const at = `http://localhost:${port + 1}`
  const server = Bun.spawn(
    ['bun', join(root, 'packages', 'fyrqo', 'bin', 'fyrqo.ts'), 'dev', '--port', String(port + 1)],
    { cwd: inSrc, stdout: 'ignore', stderr: 'ignore' },
  )
  try {
    const html = async () => (await fetch(`${at}/`, { headers: { accept: 'text/html' } })).text()
    await until(async () => (await html()).includes('Welcome to Fyrqo'))
    // The generations built so far: one folder each, the previous one removed after the next.
    const generation = (): number =>
      Math.max(
        ...readdirSync(join(inSrc, 'src', 'generated-work', 'dev', String(server.pid))).map(
          (name) => Number(name) || 0,
        ),
      )
    // The first build wrote into `src/`: a watcher that took it for an edit would build again, for ever.
    await Bun.sleep(1500)
    expect(generation()).toBe(1)

    // The second build finds the first one's JavaScript in `src/`, and is not stopped by it.
    const file = join(inSrc, 'src', 'routes', '+page.tsx')
    writeFileSync(file, (await Bun.file(file).text()).replace('Welcome to Fyrqo', 'Edited once'))
    await until(async () => (await html()).includes('Edited once'))
    await Bun.sleep(1500)
    expect(generation()).toBe(2)
    expect((await fetch(`${at}/`, { headers: { accept: 'text/html' } })).status).toBe(200)
  } finally {
    server.kill()
    rmSync(inSrc, { recursive: true, force: true })
  }
})
