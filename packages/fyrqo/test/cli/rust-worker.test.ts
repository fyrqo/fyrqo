import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type CrateInfo, findCrates } from '../../src/cli/crates.ts'
import { rustWorkerEntries, workerCrate, workerShim } from '../../src/cli/rust-worker.ts'

function app(files: Record<string, string>): { root: string; crates: CrateInfo[] } {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rust-worker-'))
  mkdirSync(join(root, 'server', 'src'), { recursive: true })
  writeFileSync(
    join(root, 'server', 'Cargo.toml'),
    '[package]\nname = "edge-server"\nversion = "0.0.0"\n',
  )
  for (const [file, code] of Object.entries(files))
    writeFileSync(join(root, 'server', 'src', file), code)
  return { root, crates: findCrates(root, 'server') }
}

const LIB = `pub mod jobs;
pub mod counter;

#[fyrqo::scheduled]
pub async fn nightly(event: worker::ScheduledEvent, env: worker::Env, ctx: worker::ScheduleContext) {}
`
const JOBS = `#[fyrqo::queue("emails")]
pub async fn emails(batch: worker::MessageBatch<Email>, env: worker::Env, ctx: worker::Context) -> worker::Result<()> { Ok(()) }

/// Thumbnails.
#[fyrqo::queue("thumbs")]
pub async fn thumbs(batch: worker::MessageBatch<String>, env: worker::Env, ctx: worker::Context) -> worker::Result<()> { Ok(()) }
`
const COUNTER = `#[durable_object]
pub struct Counter { state: State }

#[worker::durable_object(websocket)]
pub struct Room { state: State }
`

test('the Worker crate calls #[fyrqo::scheduled] / #[fyrqo::queue] and exports Durable Objects (snapshot)', () => {
  const { root, crates } = app({ 'lib.rs': LIB, 'jobs.rs': JOBS, 'counter.rs': COUNTER })
  expect(crates[0]?.worker).toEqual({
    scheduled: ['edge_server::nightly'],
    queues: [
      { queue: 'emails', path: 'edge_server::jobs::emails' },
      { queue: 'thumbs', path: 'edge_server::jobs::thumbs' },
    ],
    objects: [
      { name: 'Counter', path: 'edge_server::counter::Counter' },
      { name: 'Room', path: 'edge_server::counter::Room' },
    ],
  })
  const files = workerCrate(
    '/repo/crates',
    crates,
    { manifest: '/d/manifest.json', options: '/d/options.json', channels: '/d/channels.json' },
    { channels: true },
  )
  expect(files['src/lib.rs']).toMatchSnapshot()
  expect(files['Cargo.toml']).toContain('wasm-bindgen = "0.2"')
  const rust = rustWorkerEntries(crates, true)
  expect(rust.classes).toEqual(['Counter', 'Room', 'FyrqoChannels'])
  expect(rust.handlers).toEqual(['scheduled', 'queue'])
  expect(
    workerShim(['snippets/x/inline0.js'], rust, {
      file: 'src/worker.ts',
      classes: ['Export'],
      handlers: ['email'],
    }),
  ).toMatchSnapshot()
  rmSync(root, { recursive: true, force: true })
})

test('without entries the crate is fetch only, and the shim exports nothing else', () => {
  const { root, crates } = app({ 'lib.rs': 'pub fn x() {}\n' })
  const files = workerCrate('/repo/crates', crates, {
    manifest: '/d/manifest.json',
    options: '/d/options.json',
  })
  expect(files['src/lib.rs']).not.toContain('scheduled')
  expect(files['src/lib.rs']).not.toContain('FyrqoChannels')
  expect(files['Cargo.toml']).not.toContain('wasm-bindgen')
  const shim = workerShim([], rustWorkerEntries(crates, false))
  expect(shim).not.toContain('export {')
  expect(shim).toContain('imports.fetch(request, env, ctx)')
  rmSync(root, { recursive: true, force: true })
})

test('entries that would clash are build errors', () => {
  const twice = app({
    'lib.rs': `pub mod more;\n#[fyrqo::scheduled]\npub async fn a(e: E, v: V, c: C) {}\n#[fyrqo::queue("q")]\npub async fn q1(b: B, v: V, c: C) -> R { Ok(()) }\n`,
    'more.rs': `#[fyrqo::scheduled]\npub async fn b(e: E, v: V, c: C) {}\n`,
  })
  expect(() => rustWorkerEntries(twice.crates, false)).toThrow(
    '#[fyrqo::scheduled] is on edge_server::a and edge_server::more::b',
  )
  const queues = app({
    'lib.rs': `#[fyrqo::queue("q")]\npub async fn q1(b: B, v: V, c: C) -> R { Ok(()) }\n#[fyrqo::queue("q")]\npub async fn q2(b: B, v: V, c: C) -> R { Ok(()) }\n`,
  })
  expect(() => rustWorkerEntries(queues.crates, false)).toThrow('queue "q" has two consumers')
  const channels = app({ 'lib.rs': '#[durable_object]\npub struct FyrqoChannels {}\n' })
  expect(() => rustWorkerEntries(channels.crates, true)).toThrow("is Fyrqo's channels class")
  const rust = { classes: ['Counter'], handlers: ['scheduled'] }
  expect(() =>
    workerShim([], rust, { file: 'src/worker.ts', classes: [], handlers: ['scheduled'] }),
  ).toThrow('src/worker.ts exports scheduled, and the Rust crate has #[fyrqo::scheduled]')
  expect(() =>
    workerShim([], rust, { file: 'src/worker.ts', classes: ['Counter'], handlers: [] }),
  ).toThrow('exports class Counter')
  for (const a of [twice, queues, channels]) rmSync(a.root, { recursive: true, force: true })
})

test('jobs: the crons Fyrqo added tick the jobs, the app keeps its own, and the jobs queue is consumed', () => {
  const { root, crates } = app({ 'lib.rs': LIB, 'jobs.rs': JOBS, 'counter.rs': '' })
  const jobs = { crons: ['0 3 * * *'], others: ['*/5 * * * *'], queue: 'app-jobs' }
  const files = workerCrate(
    '/repo/crates',
    crates,
    { manifest: '/d/manifest.json', options: '/d/options.json', jobs: '/d/jobs.json' },
    { jobs },
  )
  const lib = files['src/lib.rs'] ?? ''
  expect(lib).toContain('jobs: Some(include_str!(')
  expect(lib).toContain(
    'let own = fyrqo_worker::scheduled(app::app, &BUILD, &event, env.clone(), ctx.clone(), &["0 3 * * *"], &["*/5 * * * *"]).await;',
  )
  // The app's own handlers run on the platform of their event.
  expect(lib).toContain(
    '    if own {\n        ::fyrqo_worker::own_handler(env.clone(), ::edge_server::nightly(event, env, ctx)).await\n',
  )
  expect(lib).toContain('"app-jobs" => ::fyrqo_worker::jobs_queue(')
  expect(lib).toContain(
    '"emails" => ::fyrqo_worker::own_handler(env.clone(), ::edge_server::jobs::emails(',
  )
  expect(rustWorkerEntries(crates, false, jobs).handlers).toEqual(['scheduled', 'queue'])
  // Without crates of its own, the Worker still gets both handlers for its jobs.
  const bare = app({ 'lib.rs': 'pub fn x() {}\n' })
  const only = workerCrate(
    '/repo/crates',
    bare.crates,
    { manifest: '/d/manifest.json', options: '/d/options.json', jobs: '/d/jobs.json' },
    { jobs },
  )['src/lib.rs']
  expect(only).toContain('let _ = own;')
  expect(rustWorkerEntries(bare.crates, false, jobs).handlers).toEqual(['scheduled', 'queue'])
  expect(rustWorkerEntries(bare.crates, false, { crons: [] }).handlers).toEqual(['scheduled'])
  rmSync(root, { recursive: true, force: true })
  rmSync(bare.root, { recursive: true, force: true })
})
