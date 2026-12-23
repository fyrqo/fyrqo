import { expect, test } from 'bun:test'
import { freePort, startLocal } from './local-server.ts'

const SERVE = `Bun.serve({ hostname: '127.0.0.1', port: Number(process.argv.at(-1)), fetch: () => new Response('ok') })`
const serve = (port: number) => Bun.spawn(['bun', '-e', SERVE, String(port)], { stdout: 'ignore' })
const fail = () =>
  Bun.spawn(['bun', '-e', 'process.exit(1)'], { stdout: 'ignore', stderr: 'ignore' })

test('freePort gives a port nothing listens on', async () => {
  const port = freePort()
  expect(port).toBeGreaterThan(0)
  await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow()
})

test('and never the same one twice: servers that start at once would meet', () => {
  expect(new Set(Array.from({ length: 500 }, freePort)).size).toBe(500)
})

test('startLocal waits until the server answers', async () => {
  const { proc, origin } = await startLocal('test server', serve, '/')
  try {
    expect(await (await fetch(origin)).text()).toBe('ok')
  } finally {
    proc.kill()
  }
})

test('a server that exits before answering (its port taken) is started again on another port', async () => {
  const ports: number[] = []
  const { proc } = await startLocal(
    'test server',
    (port) => {
      ports.push(port)
      return ports.length === 1 ? fail() : serve(port)
    },
    '/',
  )
  proc.kill()
  expect(ports).toHaveLength(2)
})

test('it gives up after its attempts', async () => {
  let started = 0
  const start = () => {
    started++
    return fail()
  }
  await expect(startLocal('test server', start, '/', { attempts: 2 })).rejects.toThrow(
    'test server did not start',
  )
  expect(started).toBe(2)
})
