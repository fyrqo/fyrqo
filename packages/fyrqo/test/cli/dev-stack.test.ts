import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DevStack, originalLocations, STACK_PATH } from '../../src/cli/dev-stack.ts'

const file = 'islands/Card-123.js'
const data = { version: 3, sources: ['src/Card.tsx'], names: [], mappings: ';AAEA' }
const code = `function run(){}\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(data))}`

test('inline maps resolve one-based browser positions and ignore unmapped or invalid locations', () => {
  expect(
    originalLocations(code, ['2:1', '0:1', '1:1', '2:0', 'huge', '9007199254740992:1']),
  ).toEqual(['src/Card.tsx:3:1', null, null, null, null, null])
  expect(originalLocations('throw Error("missing map")', ['1:1'])).toEqual([])
})

test('only generated JS in the two live builds can resolve a stack', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-maps-'))
  const stack = new DevStack()
  const call = (path: string, method = 'GET') => {
    const url = new URL(STACK_PATH, 'http://localhost')
    url.searchParams.set('file', path)
    url.searchParams.set('at', '2:1')
    return stack.resolve(new Request(url, { method }), url)
  }
  try {
    await Bun.write(join(dir, file), code)
    writeFileSync(join(dir, 'other.js'), code)
    stack.track(dir, [file, 'data.json'])
    expect(await (await call(`/${file}`)).json()).toEqual(['src/Card.tsx:3:1'])
    for (const path of ['/other.js', '/data.json', `/../${file}`, `//${file}`])
      expect((await call(path)).status).toBe(404)
    expect((await call(`/${file}`, 'POST')).status).toBe(404)
    stack.track(dir, [])
    expect((await call(`/${file}`)).status).toBe(200)
    stack.track(dir, [])
    expect((await call(`/${file}`)).status).toBe(404)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
