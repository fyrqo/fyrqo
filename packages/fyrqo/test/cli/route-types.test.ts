import { describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { apiDts, openapiDocument, route, s } from '#openapi'
import { writeRouteTypes } from '../../src/cli/app-types.ts'
import { channelFiles } from '../../src/cli/build.ts'

const app = join(import.meta.dir, 'fixtures', 'typed-app')
const src = join(app, 'src')
const work = join(app, '.fyrqo')
const file = join(work, 'types', 'routes.d.ts')
const sources = { channels: channelFiles(join(src, 'channels')), hooksFile: join(src, 'hooks') }

/** What the type checker says of the project in `dir`. */
function check(dir: string): { exitCode: number | null; output: string } {
  const tsc = join(dirname(Bun.resolveSync('typescript/package.json', app)), 'bin', 'tsc')
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, tsc, '-p', dir])
  return { exitCode, output: stdout.toString() + stderr.toString() }
}

describe('routes.d.ts', () => {
  test('is written from the routes and channels, and left alone when they did not change', async () => {
    rmSync(join(app, '.fyrqo'), { recursive: true, force: true })
    const first = await writeRouteTypes(work, join(src, 'routes'), sources)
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
    expect(await writeRouteTypes(work, join(src, 'routes'), sources)).toEqual({
      routes: 7,
      written: false,
    })
    expect(statSync(file).mtimeMs).toBe(before)
  })

  test('types pages, layouts, contexts, href, the API client and channels (tsc)', async () => {
    await writeRouteTypes(work, join(src, 'routes'), sources)
    expect(check(app)).toEqual({ exitCode: 0, output: '' })
    // The same with the types of an OpenAPI document beside them, here an older one of the same paths.
    const older = route({ query: s.object({ from: s.integer() }) }, async () => new Response())
    const document = openapiDocument(
      ['/api/items', '/api/users/[id]'].map((pattern) => ({
        id: pattern,
        pattern,
        layouts: [],
        endpoint: { GET: older },
      })),
      { info: { title: 'T', version: '1' } },
    )
    writeFileSync(join(work, 'types', 'api.d.ts'), apiDts(document))
    expect(check(app)).toEqual({ exitCode: 0, output: '' })
  }, 120_000)
})

describe('channels.ts', () => {
  test('is there as long as the app has a channel', async () => {
    const checks = join(work, 'types', 'channels.ts')
    await writeRouteTypes(work, join(src, 'routes'), sources)
    expect(readFileSync(checks, 'utf8')).toContain('typeof import("../../src/channels/chat.ts")')
    await writeRouteTypes(work, join(src, 'routes'), { ...sources, channels: [] })
    expect(existsSync(checks)).toBe(false)
  })

  test('a channel that differs from its contract fails the type check, declaration files or not', async () => {
    mkdirSync(work, { recursive: true })
    const dir = mkdtempSync(join(work, 'news-'))
    const news = (functions: string) => {
      writeFileSync(
        join(dir, 'src', 'channels', 'news.ts'),
        `import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'
export const contract = channel({
  client: { read: s.object({ id: s.integer() }) },
  rpc: { list: { input: s.object({ limit: s.integer() }), output: s.array(s.string()) } },
})
${functions}
`,
      )
      return check(dir).output
    }
    mkdirSync(join(dir, 'src', 'channels'), { recursive: true })
    const extended = JSON.stringify(relative(dir, join(app, 'tsconfig.json')))
    writeFileSync(
      join(dir, 'tsconfig.json'),
      `{ "extends": ${extended}, "compilerOptions": { "skipLibCheck": true }, "include": ["src", ".fyrqo/types"] }`,
    )
    writeFileSync(join(dir, 'src', 'channels', 'news.ts'), '')
    await writeRouteTypes(join(dir, '.fyrqo'), join(dir, 'src', 'routes'), {
      channels: channelFiles(join(dir, 'src', 'channels')),
    })
    const read = 'export async function read(_: Conn, data: { id: number }) { void data }'
    const list = 'export const list = (_: Conn, input: { limit: number }) => [String(input.limit)]'
    expect(news(`${read}\n${list}`)).toBe('')
    const misspelt = news(`${read.replace('read', 'red')}\n${list}`)
    expect(misspelt).toContain('.fyrqo/types/channels.ts')
    expect(misspelt).toContain("Property 'read' is missing in type 'typeof import(")
    expect(news(`${read}\n${list.replace('limit: number', 'limit: string')}`)).toContain(
      "Type 'number' is not assignable to type 'string'",
    )
    expect(news(`${read}\nexport const list = () => [1]`)).toContain(
      "Type 'number[]' is not assignable to type",
    )
  }, 120_000)
})

describe('routes.rs', () => {
  // The Rust test `crates/fyrqo/tests/routes.rs` includes this file and compiles it, so the
  // generator's output is checked by rustc, not only by text.
  test('is the shared Rust fixture (FYRQO_UPDATE_FIXTURES=1 rewrites it)', async () => {
    rmSync(join(app, '.fyrqo'), { recursive: true, force: true })
    await writeRouteTypes(work, join(src, 'routes'), { ...sources, rust: true })
    const text = readFileSync(join(app, '.fyrqo', 'rust', 'routes.rs'), 'utf8')
    const fixture = join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/routes.rs')
    if (process.env.FYRQO_UPDATE_FIXTURES) writeFileSync(fixture, text)
    expect(text).toBe(readFileSync(fixture, 'utf8'))
    expect(text).toContain('pub fn href(lang: Option<&str>) -> String {')
    expect(text).toContain('pub struct BlogSlugParams {\n        pub slug: String,\n    }')
    rmSync(join(app, '.fyrqo', 'rust'), { recursive: true, force: true })
  })
})
