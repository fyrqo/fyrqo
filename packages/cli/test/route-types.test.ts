import { describe, expect, test } from 'bun:test'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeRouteTypes } from '../src/app-types.ts'
import { channelFiles } from '../src/build.ts'

const app = join(import.meta.dir, 'fixtures', 'typed-app')
const src = join(app, 'src')
const file = join(app, '.fyrqo', 'types', 'routes.d.ts')

describe('routes.d.ts', () => {
  test('is written from the routes and channels, and left alone when they did not change', async () => {
    rmSync(join(app, '.fyrqo'), { recursive: true, force: true })
    const first = await writeRouteTypes(app, src, channelFiles(src))
    expect(first).toEqual({ routes: 7, written: true })
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('"/blog/[slug]": {\n      params: { slug: string }')
    expect(text).toContain('"/[[lang]]/pricing": {\n      params: { lang?: string }')
    expect(text).toContain('"/docs/[...path]": {\n      params: { path: string }')
    // `[name].txt` is a static segment to the matcher: no params.
    expect(text).toContain('"/files/[name].txt": {\n      params: {}')
    // Route groups: not in page ids, kept in layout ids.
    expect(text).toContain('"/about": {')
    expect(text).toContain('layouts: ["/", "/(marketing)"]')
    expect(text).toContain('"/(marketing)": { params: {}; module:')
    expect(text).toContain('chat: M<typeof import("../../src/channels/chat.ts")>')
    const before = statSync(file).mtimeMs
    expect(await writeRouteTypes(app, src, channelFiles(src))).toEqual({
      routes: 7,
      written: false,
    })
    expect(statSync(file).mtimeMs).toBe(before)
  })

  test('types pages, layouts, contexts, href, the API client and channels (tsc)', async () => {
    await writeRouteTypes(app, src, channelFiles(src))
    const tsc = join(dirname(Bun.resolveSync('typescript/package.json', app)), 'bin', 'tsc')
    const proc = Bun.spawnSync([process.execPath, tsc, '-p', join(app, 'tsconfig.json')])
    expect(proc.stdout.toString() + proc.stderr.toString()).toBe('')
    expect(proc.exitCode).toBe(0)
  }, 120_000)
})
