import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compileRustApp } from '#compiler/rust'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { findCrates } from '../../src/cli/crates.ts'
import { checkPortable } from '../../src/cli/rust.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const server = {
  'server/Cargo.toml': '[package]\nname = "local-data"\nversion = "0.1.0"\n',
  'server/src/lib.rs':
    'pub fn store() -> std::sync::Arc<dyn fyrqo::data::KvStore> {std::sync::Arc::new(fyrqo::data::MemoryKv::new())}',
  'src/routes/api/lookup/+server.ts': `import {json} from 'fyrqo/server'
export async function GET(ctx) {return json({value:await ctx.kvs.lookup.get('example')})}`,
}
const config = `export default {portable:true,data:{kvs:{lookup:{driver:{rust:'local_data::store'}}, other:{driver:'memory'}}}}`
const custom = {
  'fyrqo.config.ts': config,
  ...server,
  'src/lookup.ts': `export const lookup={async get(){return 'typescript'},async set(){},async delete(){}}`,
  'src/hooks.ts': `import {lookup} from './lookup.ts'
 import type {Drivers} from 'fyrqo/server'
 export const drivers={kvs:{lookup}} satisfies Drivers`,
}

async function compile(root: string) {
  const c = await loadConfig(root)
  return compileRustApp({
    root,
    srcDir: c.srcDir,
    crates: findCrates(root, c.backend.crate),
    drivers: c.rustDrivers,
  })
}

test('a paired store has types, native registration, TS implementation and no factory metadata in shared options', async () => {
  const root = create(custom)
  const c = await loadConfig(root)
  expect(c.app.data).toEqual({ kvs: { other: { driver: 'memory' } } })
  expect(await checkPortable(c)).toBeNull()
  const { code, files } = await compile(root)
  expect(code).toContain('b = b.named_kv("lookup", local_data::store());')
  expect(files.some((file) => file.endsWith('lookup.ts'))).toBe(false)
  await build(c, { env: {} })
  const { handler } = await import(join(c.outDir, 'server', 'entry.js'))
  const response = await handler(new Request('http://localhost/api/lookup'))
  expect(await response.json()).toEqual({ value: 'typescript' })
  expect(readFileSync(join(c.workDir, 'types', 'data.d.ts'), 'utf8')).toContain(
    'kvs: { "lookup": unknown; "other": "memory"; }',
  )
  expect(readFileSync(join(c.outDir, 'server', 'options.json'), 'utf8')).not.toContain('local_data')
}, 30000)

test('all five slots, including nested factories and escaped store names', async () => {
  const root = create({
    ...server,
    'fyrqo.config.ts': `const custom={driver:{rust:'local_data::stores::make'}}
 export default {data:{db:custom,kv:custom,files:custom,kvs:{lookup:custom},dbs:{'a"b':custom}}}`,
  })
  const { code } = await compile(root)
  for (const name of ['db', 'kv', 'files'])
    expect(code).toContain(`b = b.${name}(local_data::stores::make());`)
  expect(code).toContain('b = b.named_db("a\\"b", local_data::stores::make());')
})

test('configuration accepts only a Rust path in a linked application crate', async () => {
  for (const maker of ['pkg::make();', 'crate', 'pkg::', 'pkg::ok\n', 'local_data::db()']) {
    const root = create({
      'fyrqo.config.ts': `export default {data:{kv:{driver:{rust:${JSON.stringify(maker)}}}}}`,
    })
    await expect(loadConfig(root)).rejects.toThrow('data.kv')
  }
  await expect(
    compile(create({ ...server, 'fyrqo.config.ts': config.replace('local_data', 'other') })),
  ).rejects.toThrow('workspace member')
  await expect(
    loadConfig(
      create({
        'fyrqo.config.ts': `export default {data:{db:{driver:{rust:'local_data::db'},path:'ignored'}}}`,
      }),
    ),
  ).rejects.toThrow('no path or binding')
})

test('unpaired and ambiguous TS drivers are rejected, and unrelated hooks stay checked', async () => {
  for (const [hooks, reason] of [
    ['export const drivers={kvs:{lookup: {}, missing: {}}}', 'drivers.kvs.missing'],
    // A store may have these names; the app's queue and broker have no option in `data`.
    ['export const drivers={kvs:{lookup: {}, queue: {}}}', 'Set data.kvs.queue.driver.rust'],
    ['export const drivers={kvs:{lookup: {}}, queue: {}}', "set `jobs.driver` to 'database'"],
    ['export const drivers={kvs:{lookup: {}}, pubsub: {}}', '`App::builder().pubsub(…)`'],
    ['export const drivers={...all}', 'explicit keys'],
    ["export {drivers} from './lookup.ts'", 'explicit keys'],
    [
      `${custom['src/hooks.ts']}\nexport class NonPortable { n = 0; add() { this.n += 1 } }`,
      'A class is portable',
    ],
  ] as const) {
    const root = create({ ...custom, 'src/hooks.ts': hooks })
    expect(await checkPortable(await loadConfig(root))).toContain(reason)
  }
})

test('a native-only store cannot silently turn into a memory store in the TS host', async () => {
  const c = await loadConfig(create({ ...server, 'fyrqo.config.ts': config }))
  await build(c, { env: {} })
  const { drivers } = await import(join(c.outDir, 'server', 'entry.js'))
  expect(() => drivers.kvs.lookup({ env: {} })).toThrow('drivers.kvs.lookup')
}, 30000)
