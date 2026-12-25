import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { compileRustApp } from '#compiler/rust'
import { openapiDocument } from '#openapi'
import { scanRoutes } from '#router/scan'
import { writeRouteTypes } from '../../src/cli/app-types.ts'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { dispatchRs, findCrates, isRoutePath, rustDts } from '../../src/cli/crates.ts'
import { routeReport } from '../../src/cli/routes.ts'
import { rustApiFiles } from '../../src/cli/rust-api.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const source = `
#[derive(serde::Deserialize, serde::Serialize, fyrqo::Data)]
#[serde(rename_all = "camelCase")]
pub struct Item { item_id: u32, #[serde(rename = "display")] label: Option<std::string::String> }

#[fyrqo::api(GET, "/items/[id]")]
pub async fn item(id: u32, detail: Option<bool>) -> Result<Vec<Item>, String> { todo!() }
#[fyrqo::api(PUT, "/items/[id]",)]
pub fn save(body: Item, id: u32) -> Item { todo!() }
#[fyrqo::api(GET, "/")]
pub fn ping() -> &'static str { "ok" }
#[fyrqo::export]
pub fn local() {}
// #[fyrqo::api(POST, "/ignored")] pub fn ignored() {}
const DOC: &str = r#"#[fyrqo::api(POST, "/ignored")] pub fn ignored() {}"#;
`

async function fixture(code = source) {
  const root = create({
    'server/Cargo.toml': '[package]\nname = "test-server"\n',
    'server/src/lib.rs': code,
  })
  const config = await loadConfig(root)
  const crates = findCrates(root, config.backend.crate)
  return { config, crates, root, routesDir: config.routesDir }
}

test('Rust-first endpoints join route discovery, client types, route reports and native compilation', async () => {
  const { config, crates, root, routesDir } = await fixture()
  const endpoints = rustApiFiles(config, crates)
  expect([...endpoints.keys()]).toEqual(['items/[id]', ''])
  expect(rustDts(crates)).toContain(
    'function item(id: number, detail: boolean | null): Promise<Item[]>',
  )
  const apiBase = '/v1'
  const scan = await scanRoutes(routesDir, {
    apiBase,
    endpoints,
    routes: { include: ['/v1/items/**'] },
  })
  expect(scan.routes.map((r) => r.pattern)).toEqual(['/v1/items/[id]'])
  expect(scan.left?.map((r) => r.pattern)).toEqual(['/v1'])
  const report = await routeReport(routesDir, undefined, apiBase, [], endpoints)
  expect(report.routes.map((r) => r.pattern).sort()).toEqual(['/v1', '/v1/items/[id]'])
  const result = await writeRouteTypes(config.workDir, routesDir, {
    apiBase,
    endpoints,
    rust: true,
  })
  expect(result.routes).toBe(2)
  expect(readFileSync(join(config.workDir, 'types/routes.d.ts'), 'utf8')).toContain(
    '/v1/items/[id]',
  )
  const native = await compileRustApp({ root, srcDir: config.srcDir, crates, endpoints, apiBase })
  expect(native.code).toContain('test_server::__fyrqo_export_item')
  expect(native.code).toContain('test_server::__fyrqo_export_save')
  expect(native.code).toContain('test_server::__fyrqo_export_ping')
  expect(native.code).not.toContain('test_server::__fyrqo_export_local')
})

test('a path that the crate has no longer leaves no generated module', async () => {
  const { config, root } = await fixture()
  const [item, ping] = [...rustApiFiles(config).values()] as [string, string]
  writeFileSync(join(root, 'server/src/lib.rs'), source.replaceAll('/items/[id]', '/things/[id]'))
  const [thing, same] = [...rustApiFiles(config).values()] as [string, string]
  expect([thing, ping].map(existsSync)).toEqual([true, true])
  expect(same).toBe(ping)
  expect(existsSync(dirname(item))).toBe(false)
})

test('the generated handlers validate HTTP input before dispatch and describe JSON output', async () => {
  const { config, root } = await fixture()
  const file = rustApiFiles(config).get('items/[id]')
  if (!file) throw new Error('missing endpoint')
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(resolve(import.meta.dir, '../..'), join(root, 'node_modules/fyrqo'), 'junction')
  // Replace the native call only. Real HTTP parsing and response validation stay in the generated endpoint.
  writeFileSync(
    join(root, 'mock.ts'),
    `
    export function item(id: number, detail: boolean | null) { return [{itemId: id, display: detail === null ? null : String(detail)}] }
    export function save(body: unknown) { return body }
  `,
  )
  writeFileSync(
    join(root, '+server.ts'),
    readFileSync(file, 'utf8').replaceAll('rust:test_server', './mock.ts'),
  )
  const endpoint = await import(join(root, '+server.ts'))
  const ctx = (id: string, query = '', body?: unknown) => {
    const url = new URL(`http://example.test/items/${id}${query}`)
    const request = new Request(
      url,
      body
        ? {
            method: 'PUT',
            body: JSON.stringify(body),
            headers: { 'content-type': 'application/json' },
          }
        : {},
    )
    return { request, url, params: { id }, locals: {}, route: { id: 'items/[id]' } }
  }
  expect(await (await endpoint.GET(ctx('7'))).json()).toEqual([{ itemId: 7, display: null }])
  expect(await (await endpoint.GET(ctx('7', '?detail=false'))).json()).toEqual([
    { itemId: 7, display: 'false' },
  ])
  for (const invalid of [ctx('-1'), ctx('4294967296'), ctx('NaN'), ctx('3', '?detail=invalid')])
    expect((await endpoint.GET(invalid)).status).toBe(400)
  expect((await endpoint.PUT(ctx('1', '', { itemId: -1 }))).status).toBe(400)
  expect(await (await endpoint.PUT(ctx('1', '', { itemId: 1 }))).json()).toEqual({ itemId: 1 })
  const doc = openapiDocument(
    [{ id: 'items/[id]', pattern: '/items/[id]', layouts: [], endpoint }],
    { info: { title: 'Example', version: '1' } },
  )
  expect(JSON.stringify(doc)).toContain('/items/{id}')
  expect(JSON.stringify(doc)).toContain('"display"')
})

test('a body may leave out what serde fills in, and an answer has all that serde writes', async () => {
  const derive = '#[derive(serde::Deserialize, serde::Serialize)]'
  const { config, root } = await fixture(`
${derive}
#[serde(deny_unknown_fields)]
pub struct Strict { pub a: u8 }
${derive}
pub struct Post {
  pub title: String,
  #[serde(skip_serializing_if = "Vec::is_empty")] pub tags: Vec<String>,
  #[serde(default, skip_serializing_if = "Vec::is_empty")] pub notes: Vec<String>,
  #[serde(default = "one")] pub stars: u8,
  #[serde(rename = "from")] pub sender: Option<String>,
  #[cfg_attr(not(feature = "old"), serde(rename = "with"))] pub kind: bool,
  #[cfg(feature = "old")] pub gone: u8,
  pub größe: u8,
}
#[fyrqo::api(POST, "/strict")] pub fn strict(body: Strict) -> Strict { body }
#[fyrqo::api(POST, "/post")] pub fn post(body: Post) -> Post { body }
`)
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(resolve(import.meta.dir, '../..'), join(root, 'node_modules/fyrqo'), 'junction')
  writeFileSync(
    join(root, 'mock.ts'),
    'export const strict = (body: unknown) => body, post = strict',
  )
  const endpoint = async (path: string) => {
    const code = readFileSync(rustApiFiles(config).get(path) ?? '', 'utf8')
    writeFileSync(join(root, `${path}.ts`), code.replaceAll('rust:test_server', './mock.ts'))
    const { POST } = await import(join(root, `${path}.ts`))
    return {
      schema: POST['~openapi'],
      async status(body: unknown) {
        const url = new URL(`http://example.test/${path}`)
        const headers = { 'content-type': 'application/json' }
        const request = new Request(url, { method: 'POST', body: JSON.stringify(body), headers })
        return (await POST({ request, url, params: {}, locals: {}, route: { id: path } })).status
      },
    }
  }
  const strict = await endpoint('strict')
  expect([await strict.status({ a: 1 }), await strict.status({ a: 1, b: 2 })]).toEqual([200, 400])
  const post = await endpoint('post')
  const least = { title: 'x', tags: [], with: true, größe: 1 }
  expect(await post.status(least)).toBe(200)
  expect(await post.status({ ...least, from: null, stars: 2, notes: ['a'] })).toBe(200)
  for (const name of Object.keys(least))
    expect([name, await post.status({ ...least, [name]: undefined })]).toEqual([name, 400])
})

test('a contract that serde would not keep stops the build, with the attribute', async () => {
  const api = (method: string, signature: string) =>
    `#[fyrqo::api(${method}, "/")] pub fn go${signature} { todo!() }`
  const struct = (field: string, outer = '') =>
    `#[derive(serde::Deserialize, serde::Serialize)]\n${outer}\npub struct Old { ${field} }`
  const alias = struct('#[serde(alias = "b")] pub a: u8')
  for (const [code, message] of [
    [alias + api('POST', '(body: Old)'), 'body type Old (#[serde(alias)])'],
    [struct('#[serde(flatten)] pub a: Inner') + api('GET', '() -> Old'), '(#[serde(flatten)])'],
    [struct('pub a: u8', '#[serde(from = "u8")]') + api('GET', '() -> Old'), '(#[serde(from)])'],
    [
      struct('#[serde(rename(serialize = "b"))] pub a: u8') + api('GET', '() -> Old'),
      '(#[serde(rename(…))])',
    ],
    [struct('a: u8') + api('GET', '() -> Old'), 'a private field'],
    [
      `pub struct Old { pub a: u8 } impl serde::Serialize for Old {} ${api('GET', '() -> Old')}`,
      'a Serialize or Deserialize of its own',
    ],
  ] as const)
    await expect(fixture(code).then(({ config }) => rustApiFiles(config))).rejects.toThrow(message)
  for (const code of [
    // An answer has one name for each field.
    alias,
    // The trait is `From`: that what it takes can be written says nothing about the struct.
    `${struct('pub a: u8')} impl<T: serde::Serialize> From<Vec<T>> for Old { }`,
  ])
    expect(rustApiFiles((await fixture(code + api('GET', '() -> Old'))).config).size).toBe(1)
})

test('a Rust-only backend builds without a src folder and passes named arguments across the addon boundary', async () => {
  const { root, config } = await fixture()
  const addon = join(root, 'addon.cjs')
  writeFileSync(
    addon,
    'exports.call = (name, args) => JSON.stringify({name, args: JSON.parse(args)})',
  )
  const result = await build(config, { env: {}, dev: true, addon })
  const app: { handler: (request: Request) => Promise<Response> } = await import(result.serverEntry)
  const response = await app.handler(new Request('http://example.test/items/42?detail=false'))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ name: 'test_server.item', args: [42, false] })
  expect(result.clientInputs).toEqual([])
})

test('an endpoint that takes the request or can answer by its error is called with it, any other as before', async () => {
  const { config, crates, root } = await fixture(`
#[fyrqo::api(GET, "/ctx/[id]")] pub fn ctx(ctx: &fyrqo::Ctx, id: u32) -> String { todo!() }
#[fyrqo::api(GET, "/err")] pub fn err() -> fyrqo::Result<u8> { todo!() }
#[fyrqo::api(POST, "/made", status = 201)] pub fn made(body: u8) -> Result<u8, fyrqo::Error> { todo!() }
#[fyrqo::api(DELETE, "/gone", status = 204,)] pub fn gone() -> Result<(), std::string::String> { todo!() }
#[fyrqo::api(GET, "/text")] pub fn text() -> Result<u8, &'static str> { todo!() }
#[fyrqo::api(GET, "/plain")] pub fn plain() -> u8 { todo!() }
#[fyrqo::export] pub fn local(ctx: &fyrqo::Ctx) -> fyrqo::Result<u8> { todo!() }
`)
  const files = rustApiFiles(config, crates)
  const code = (path: string) => readFileSync(files.get(path) ?? '', 'utf8')
  expect(code('ctx/[id]')).toContain("import { ctx$request as callGET } from 'rust:test_server'")
  expect(code('ctx/[id]')).toContain(
    'async (ctx, input) => json(await callGET(ctx, input.params.id)))',
  )
  expect(code('err')).toContain('async (ctx) => json(await callGET(ctx)))')
  expect(code('made')).toContain('responses: { 201: s.integer()')
  expect(code('made')).toContain('json(await callPOST(ctx, input.body), { status: 201 }))')
  expect(code('gone')).toContain('await callDELETE(); return new Response(null, { status: 204 })')
  for (const path of ['text', 'plain'])
    expect(code(path)).toContain(
      `import { ${path} as callGET } from 'rust:test_server'\nexport const GET = route({ responses: { 200: s.integer().min(0).max(255) } }, async () => json(await callGET()))`,
    )
  const types = rustDts(crates)
  expect(types).toContain(
    "export function ctx$request(ctx: import('fyrqo/server').RequestContext, id: number): Promise<string>",
  )
  expect(types.match(/\$request/g)).toHaveLength(3)
  const dispatch = dispatchRs(crates)
  expect(dispatch).toContain(
    '"test_server.err$request" => fyrqo::endpoint::answer(args, test_server::__fyrqo_api_err).await',
  )
  expect(dispatch).toContain('"test_server.err" => test_server::__fyrqo_export_err(args).await')
  const native = await compileRustApp({
    root,
    srcDir: config.srcDir,
    crates,
    endpoints: files,
  })
  expect(native.code).toContain(
    'fyrqo::endpoint::call("ctx", test_server::__fyrqo_api_ctx, &ctx, &[',
  )
  expect(native.code).toContain(
    'fyrqo::bridge::call_export("plain", test_server::__fyrqo_export_plain, &[',
  )
  // The status is in the document and in the types of the client.
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(resolve(import.meta.dir, '../..'), join(root, 'node_modules/fyrqo'), 'junction')
  writeFileSync(join(root, 'mock.ts'), 'export const gone = () => null, made$request = (_, x) => x')
  const load = async (path: string) => {
    writeFileSync(join(root, `${path}.ts`), code(path).replaceAll('rust:test_server', './mock.ts'))
    return import(join(root, `${path}.ts`))
  }
  const [gone, made] = [await load('gone'), await load('made')]
  const doc = openapiDocument(
    [
      { id: 'gone', pattern: '/gone', layouts: [], endpoint: gone },
      { id: 'made', pattern: '/made', layouts: [], endpoint: made },
    ],
    { info: { title: 'Example', version: '1' } },
  )
  const paths = JSON.stringify(doc.paths)
  expect(paths).toContain('"204":{"description":"No Content"}')
  expect(paths).toContain('"201":{')
  expect(paths).not.toContain('"200":{')
})

test('backend isolation and collisions with grouped TS routes', async () => {
  const { config, crates, routesDir } = await fixture()
  expect(
    rustApiFiles({ ...config, backend: { ...config.backend, crate: 'other' } }, crates).size,
  ).toBe(0)
  const endpoints = rustApiFiles(config)
  const dir = join(routesDir, '(private)/items/[slug]')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '+server.ts'), 'export const GET = () => new Response()')
  await expect(scanRoutes(routesDir, { endpoints })).rejects.toThrow('Conflicting endpoints')
})

test('the build reads the paths the macro takes', () => {
  const cases = readFileSync(
    join(import.meta.dir, '../../../../crates/fyrqo-macros/tests/fixtures/route-paths.txt'),
    'utf8',
  )
    .split('\n')
    .filter((line) => /^[+-]/.test(line))
  expect(cases.length).toBeGreaterThan(20)
  for (const line of cases)
    expect([line, isRoutePath(line.slice(1).trim())]).toEqual([line, line.startsWith('+')])
})

test('invalid or ambiguous contracts fail before code generation', async () => {
  for (const [code, message] of [
    ['#[fyrqo::api(HEAD, "/")] pub fn head() {}', 'HTTP method'],
    ['#[fyrqo::api(GET, "/../file")] pub fn bad() {}', 'absolute route'],
    ['#[fyrqo::api(GET, "/[id]")] pub fn bad() {}', 'missing path argument'],
    ['#[fyrqo::api(GET, "/")] pub fn bad(body: String) {}', 'body requires'],
    ['#[fyrqo::api(GET, "/")] pub fn bad() -> Secret { todo!() }', 'unsupported response'],
    ['#[fyrqo::api(GET, "/", status = 404)] pub fn bad() {}', '200 to 204'],
    ['#[fyrqo::api(GET, "/", code = 201)] pub fn bad() {}', 'status = 201'],
    ['#[fyrqo::api(GET, "/", status = 204)] pub fn bad() -> u8 { 1 }', 'has no body'],
    [
      '#[fyrqo::api(GET, "/")] pub fn first() {} #[fyrqo::api(GET, "/")] pub fn second() {}',
      'duplicate GET',
    ],
  ]) {
    if (!code || !message) throw new Error('missing case')
    await expect(fixture(code).then(({ config }) => rustApiFiles(config))).rejects.toThrow(message)
  }
})
