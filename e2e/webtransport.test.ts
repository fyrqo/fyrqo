/**
 * Channels over WebTransport, from a real Chrome to the native Rust listener
 * (`crates/fyrqo-server/examples/webtransport.rs`, which prints what its channel hears). No fake shows how a session
 * ends: what of it still arrives, and that the tab lives on, which Chrome ends when a stream is aborted at the
 * wrong moment.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Browser } from 'playwright-core'
import { chromium } from 'playwright-core'
import type { Action, Host } from './fixtures/webtransport/page.ts'

const root = join(import.meta.dir, '..')
let site: ReturnType<typeof Bun.serve> | undefined
let listener: ReturnType<typeof Bun.spawn> | undefined
let browser: Browser | undefined
let host: Host
/** What the channel heard, in order. */
const heard: string[] = []

beforeAll(async () => {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'fixtures', 'webtransport', 'page.ts')],
  })
  const script = await built.outputs[0]?.text()
  // http://localhost is a secure context, as WebTransport wants.
  site = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(`<!doctype html><title>room</title><script type="module">${script}</script>`, {
        headers: { 'content-type': 'text/html' },
      }),
  })
  const env = {
    ...process.env,
    PATH: `${process.env.PATH}:${join(homedir(), '.cargo', 'bin')}`,
    CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR ?? join(root, 'target'),
  }
  const feature = ['--features', 'webtransport', '--example', 'webtransport']
  const cargo = Bun.spawnSync(
    ['cargo', 'build', '--locked', '-q', '-p', 'fyrqo-server', ...feature],
    { cwd: root, env, stderr: 'inherit' },
  )
  if (cargo.exitCode !== 0) throw new Error('cargo build failed')
  const program = join(env.CARGO_TARGET_DIR, 'debug', 'examples', 'webtransport')
  const running = Bun.spawn([program, `http://localhost:${site.port}`], { stdout: 'pipe' })
  listener = running
  const ready = Promise.withResolvers<Host>()
  void (async () => {
    let rest = ''
    for await (const chunk of running.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('{')) ready.resolve(JSON.parse(line))
        else heard.push(line)
      }
    }
    ready.reject(new Error('the listener stopped'))
  })()
  host = await ready.promise
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
}, 900_000)

afterAll(async () => {
  await browser?.close()
  listener?.kill()
  site?.stop(true)
})

/** Runs `action` in a tab of its own, and waits until the channel has heard `lines` more. */
async function visit(action: Action, lines: number): Promise<{ result: unknown; heard: string[] }> {
  const start = heard.length
  const page = await browser?.newPage()
  if (!page) throw new Error('no browser')
  await page.goto(`http://localhost:${site?.port}`)
  // A tab that Chrome ended rejects this.
  const result = await page.evaluate(`actions.${action}(${JSON.stringify(host)})`)
  expect(await page.title()).toBe('room')
  await page.close()
  for (const end = Date.now() + 20_000; heard.length < start + lines && Date.now() < end; )
    await Bun.sleep(10)
  return { result, heard: heard.slice(start) }
}

test('an event sent right before close() arrives, and leave runs once', async () => {
  expect(await visit('emit', 2)).toEqual({
    result: 'closed',
    heard: ['said the last words', 'left'],
  })
})

test('a call sent right before close() runs, though its caller is told that nobody waits', async () => {
  expect(await visit('call', 2)).toEqual({
    result: 'Disconnected',
    heard: ['said the last call', 'left'],
  })
})

test('a burst larger than the queue arrives in order and is answered, over a second session', async () => {
  const { result, heard } = await visit('burst', 42)
  expect(result).toBe('40 answers, 2 sessions')
  const numbers = Array.from({ length: 40 }, (_, i) => `said ${i}`)
  expect(heard.filter((line) => line !== 'left')).toEqual(numbers)
  expect(heard.filter((line) => line === 'left')).toHaveLength(2)
})

test('a server that takes no more messages is left after five seconds', async () => {
  expect(await visit('hang', 2)).toEqual({ result: 5, heard: ['hangs', 'left'] })
})

test('closing the tab ends the connection', async () => {
  expect(await visit('stay', 2)).toEqual({ result: 'here', heard: ['said here', 'left'] })
})
