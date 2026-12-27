/** The fast ways through a server, in a built one: what the sources do says nothing of what a build makes of them. */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { startLocal } from '../../../../scripts/local-server.ts'
import { buildApp } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const endpoint = (body: string): string =>
  `import { json } from 'fyrqo/server'\nexport const GET = ${body}\n`
const FILES = {
  'src/routes/now/+server.ts': endpoint(`() => json({ hello: 'world' })`),
  'src/routes/later/+server.ts': endpoint(`async () => json({ hello: 'world' })`),
  'src/routes/who/+server.ts': endpoint(`(ctx) => json({ ip: ctx.platform.clientAddress })`),
  'src/routes/platform/+server.ts': endpoint(
    `(ctx) => json({ names: Object.keys(ctx.platform), ip: { ...ctx.platform }.clientAddress })`,
  ),
  'fyrqo.config.ts': `import { defineConfig } from 'fyrqo/config'
export default defineConfig({ server: { reserve: 0.95, reserveInterval: 20 } })
`,
}

/** Starts the built app of `FILES`, has `ask` ask it, and says what its server did for that. */
async function counted(args: string[], ask: (origin: string) => Promise<unknown>) {
  const root = linkFyrqo(create(FILES))
  await buildApp(await loadConfig(root, 'production'), { sbom: false, version: '0.0.0' })
  const preload = join(import.meta.dir, 'fixtures/counted.ts')
  const { proc, origin } = await startLocal(
    'a built app',
    (port) =>
      Bun.spawn(
        [process.execPath, '--preload', preload, 'dist/index.js', '--workers', '1', ...args],
        {
          cwd: root,
          env: { ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: `${port}` },
          stdout: 'pipe',
          stderr: 'inherit',
        },
      ),
    '/now',
  )
  const answer = await ask(origin)
  proc.kill('SIGTERM')
  const said = proc instanceof Object && 'stdout' in proc ? proc.stdout : undefined
  const text = said instanceof ReadableStream ? await new Response(said).text() : ''
  const seen: unknown = JSON.parse(/^seen (.*)$/m.exec(text)?.[1] ?? 'null')
  return { seen, answer }
}
const texts = async (origin: string, path: string): Promise<string[]> => {
  const all: string[] = []
  for (let i = 0; i < 3; i++) all.push(await (await fetch(origin + path)).text())
  return all
}

test('the server has the answers of the app at once, and asks for no address that nobody reads', async () => {
  const hello = Array(3).fill('{"hello":"world"}')
  const now = await counted(['--usage', 'full'], (origin) => texts(origin, '/now'))
  // With the request that found out whether it is up.
  expect(now).toEqual({ answer: hello, seen: { atOnce: 4, later: 0, addresses: 0, sleeps: 0 } })
  // Who waits may still ask for it when the host has it no more.
  const later = await counted(['--usage', 'full'], (origin) => texts(origin, '/later'))
  expect(later).toEqual({ answer: hello, seen: { atOnce: 1, later: 3, addresses: 3, sleeps: 0 } })
  const who = await counted(['--usage', 'full'], (origin) => texts(origin, '/who'))
  expect(who).toEqual({
    answer: Array(3).fill('{"ip":"127.0.0.1"}'),
    seen: { atOnce: 4, later: 0, addresses: 3, sleeps: 0 },
  })
}, 60_000)

test('over its share it sleeps for moments, and still has every answer at once', async () => {
  const { seen, answer } = await counted([], async (origin) => {
    const until = performance.now() + 400
    let wrong = 0
    while (performance.now() < until)
      for (const text of await texts(origin, '/now')) if (text !== '{"hello":"world"}') wrong++
    return wrong
  })
  expect(answer).toBe(0)
  expect(seen).toMatchObject({ later: 0, addresses: 0 })
  expect(Reflect.get(Object(seen), 'sleeps')).toBeGreaterThan(3)
}, 60_000)

test('an app finds the fields of its platform on it, and in a copy', async () => {
  const { answer } = await counted(['--usage', 'full'], (origin) => texts(origin, '/platform'))
  const [first, ...others] = Array.isArray(answer) ? answer : []
  const seen: unknown = JSON.parse(first)
  expect(seen).toMatchObject({ ip: '127.0.0.1' })
  expect(Reflect.get(Object(seen), 'names')).toEqual(
    expect.arrayContaining([
      'env',
      'ctx',
      'waitUntil',
      'clientAddress',
      'host',
      'upgradeWebSocket',
    ]),
  )
  expect(others).toEqual([first, first])
}, 60_000)
