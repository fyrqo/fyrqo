/** Which addresses are no file's, by the names that the folder of the files has; and when an open file is closed. */
import { afterAll, describe, expect, test } from 'bun:test'
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listed, nodeFiles, partOf } from '../../src/serve/files.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-files-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
mkdirSync(join(dir, 'docs'))
for (const name of ['index.html', 'about.html', 'plain', 'docs/first.html'])
  writeFileSync(join(dir, name), '')
symlinkSync(join(dir, 'docs'), join(dir, 'linked'))
const files = listed(nodeFiles, dir)

test.each([
  ['/orders', true],
  ['/orders/7', true],
  ['/docs/second', true],
  // A file of that name, and the page of one.
  ['/plain', false],
  ['/about.html', false],
  ['/about', false],
  ['/docs/first', false],
  // What may come later, or was not looked into.
  ['/.well-known/acme', false],
  ['/linked/first', false],
])('%s is no file: %p', (name, none) => {
  expect(files.lacks?.(name)).toBe(none)
  // The two questions that it stands for.
  expect(!files.has?.(name) && !files.has?.(`${name}.html`)).toBe(none)
})

describe.skipIf(process.platform !== 'linux')('a large file is open until', () => {
  const path = join(dir, 'large')
  const text = 'fyrqo'.repeat(60_000)
  writeFileSync(path, text)
  const open = (): number =>
    readdirSync('/proc/self/fd').filter((fd) => {
      try {
        return readlinkSync(`/proc/self/fd/${fd}`) === path
      } catch {
        return false
      }
    }).length
  const answer = async (): Promise<Response> => {
    const file = await nodeFiles.open(path)
    if (!file) throw new Error('the file is not there')
    expect([file.size, open()]).toEqual([text.length, 1])
    const response = new Response(await file.body(0, file.size - 1))
    // The body has it now.
    file.close()
    expect(open()).toBe(1)
    return response
  }

  test('its last byte is read, by whoever has the body', async () => {
    const wrapped = new Response((await answer()).body, { headers: { 'x-own': '1' } })
    Bun.gc(true)
    await Bun.sleep(5)
    expect(await wrapped.text()).toBe(text)
    expect(open()).toBe(0)
  })

  test('the visitor leaves, also in the middle', async () => {
    await (await answer()).body?.cancel()
    expect(open()).toBe(0)
    const reader = (await answer()).body?.getReader()
    expect((await reader?.read())?.value?.length).toBe(65_536)
    await reader?.cancel()
    expect(open()).toBe(0)
    // While a read is under way: closed as soon as that is over.
    const other = (await answer()).body?.getReader()
    const read = other?.read()
    await other?.cancel()
    await read
    await Bun.sleep(20)
    expect(open()).toBe(0)
  })

  test('somebody takes the part, which only works before it is read', async () => {
    const { body } = await answer()
    const part = partOf({ body })
    part?.take()
    expect([part?.start, part?.end, open()]).toEqual([0, text.length - 1, 1])
    closeSync(part?.fd ?? -1)
    expect(partOf({ body })).toBeUndefined()
    const begun = await answer()
    const reader = begun.body?.getReader()
    await reader?.read()
    reader?.releaseLock()
    expect(partOf(begun)).toBeUndefined()
    await begun.body?.cancel()
    expect(open()).toBe(0)
  })

  test('nobody can read it any more', async () => {
    for (let i = 0; i < 20; i++) await (await nodeFiles.open(path))?.body(0, text.length - 1)
    for (let i = 0; i < 100 && open() > 0; i++) {
      Bun.gc(true)
      await Bun.sleep(10)
    }
    expect(open()).toBeLessThanOrEqual(1)
  })
})
