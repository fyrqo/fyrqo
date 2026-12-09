import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { devExecutionContext, startDevPlatform } from '../src/dev.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-cf-dev-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

test('waitUntil work is kept until settled, and a rejection is logged, not thrown', async () => {
  const { ctx, settle } = devExecutionContext()
  let done = false
  ctx.waitUntil(Bun.sleep(20).then(() => (done = true)))
  const error = console.error
  const logged: unknown[] = []
  console.error = (...args: unknown[]) => logged.push(args[0])
  try {
    ctx.waitUntil(Promise.reject(new Error('boom')))
    await settle()
  } finally {
    console.error = error
  }
  expect(done).toBe(true)
  expect(logged).toEqual(['[fyrqo] waitUntil:'])
})

test('no wrangler config: no bindings, and the config files are watched for one to appear', async () => {
  const handle = await startDevPlatform({ root, log: () => {} }, { persist: true })
  expect(handle?.platform).toEqual({})
  expect(handle?.files).toEqual([
    join(root, 'wrangler.json'),
    join(root, 'wrangler.jsonc'),
    join(root, 'wrangler.toml'),
  ])
})

test('a config but no wrangler installed: one line saying so, and no bindings', async () => {
  writeFileSync(join(root, 'wrangler.jsonc'), '{ "name": "x", "kv_namespaces": [] }')
  const logs: string[] = []
  const handle = await startDevPlatform({ root, log: (m) => logs.push(m) }, { persist: true })
  await startDevPlatform({ root, log: (m) => logs.push(m) }, { persist: true })
  expect(handle?.platform).toEqual({})
  expect(handle?.files).toEqual([join(root, 'wrangler.jsonc')])
  expect(logs).toEqual([
    'cloudflare: wrangler is not installed, so dev has no bindings (platform.env): bun add -d wrangler @cloudflare/workers-types',
  ])
})

test('an unknown environment fails with the environments there are', async () => {
  writeFileSync(join(root, 'wrangler.jsonc'), '{ "name": "x", "env": { "staging": {} } }')
  await expect(
    startDevPlatform({ root, log: () => {} }, { env: 'prod', persist: true }),
  ).rejects.toThrow('no environment "prod" (env.prod); it has: staging')
})
