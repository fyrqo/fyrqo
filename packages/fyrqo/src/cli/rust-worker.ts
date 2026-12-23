/**
 * The Cloudflare Rust Worker's generated crate (RFC 0003 §7): `lib.rs` with the app behind `#[event(fetch)]`, the
 * `scheduled` and `queue` handlers of the app's crates and of its jobs, Durable Objects, and the JS shim next to the
 * Wasm.
 */
import { RUST_WORKER_CRATE, RUST_WORKER_FEATURES } from '#config/defaults'
import { CLOUDFLARE_CHANNELS_CLASS } from '#config/defaults-hosts'
import { type BuiltinFeatures, fyrqoDep, withFeatures } from './crate-version.ts'
import { type CrateInfo, patchSection } from './crates.ts'

/** What the Rust Worker exports besides `fetch` (RFC 0003 §7). */
export interface RustWorkerExports {
  /** Durable Object classes: the app crates' `#[durable_object]` structs, and `FyrqoChannels`. */
  classes: string[]
  /** `scheduled` / `queue`, from `#[fyrqo::scheduled]` / `#[fyrqo::queue]`. */
  handlers: string[]
}

/** The Worker entries of the app's crates; two `scheduled`s or two consumers of a queue are errors. */
export function rustWorkerEntries(
  user: CrateInfo[],
  channels: boolean,
  jobs?: WorkerJobs,
): {
  scheduled?: string
  queues: { queue: string; path: string }[]
  objects: string[]
} & RustWorkerExports {
  const scheduled = user.flatMap((c) => c.worker.scheduled)
  if (scheduled.length > 1)
    throw new Error(
      `#[fyrqo::scheduled] is on ${scheduled.join(' and ')}: a Worker has one cron handler`,
    )
  const queues = user.flatMap((c) => c.worker.queues)
  for (const q of queues) {
    if (!q.queue) throw new Error(`#[fyrqo::queue] on ${q.path} needs the queue's name`)
    const twice = queues.find((o) => o !== q && o.queue === q.queue)
    if (twice) throw new Error(`queue "${q.queue}" has two consumers: ${q.path} and ${twice.path}`)
  }
  const objects = user.flatMap((c) => c.worker.objects)
  const classes = objects.map((o) => o.name)
  if (channels) {
    if (classes.includes(CLOUDFLARE_CHANNELS_CLASS))
      throw new Error(
        `#[durable_object] ${CLOUDFLARE_CHANNELS_CLASS} is Fyrqo's channels class: rename it`,
      )
    classes.push(CLOUDFLARE_CHANNELS_CLASS)
  }
  for (const c of classes)
    if (classes.indexOf(c) !== classes.lastIndexOf(c))
      throw new Error(
        `two #[durable_object] structs are named ${c}: the Worker exports classes by name`,
      )
  return {
    ...(scheduled[0] ? { scheduled: scheduled[0] } : {}),
    queues,
    objects: objects.map((o) => o.path),
    classes,
    handlers: [
      ...(scheduled[0] || jobs ? ['scheduled'] : []),
      ...(queues.length || jobs?.queue ? ['queue'] : []),
    ],
  }
}

/** The app's jobs in a Rust Worker: the crons Fyrqo added (the app's own `scheduled` doesn't get them), the app's
 * other ones, and the jobs queue it consumes (`cloudflare-queues`). */
export interface WorkerJobs {
  crons: string[]
  others?: string[]
  queue?: string
}

/** The app's own handler, called on the platform of its event. */
const own = (path: string, args: string): string =>
  `::fyrqo_worker::own_handler(env.clone(), ::${path}(${args}, env, ctx)).await`

/** The `#[event(scheduled)]` of `lib.rs`: the jobs' tick, then the app's own handler for its crons. */
function scheduledItem(user: string | undefined, jobs: WorkerJobs | undefined): string {
  if (!jobs)
    return user
      ? `#[worker::event(scheduled)]
async fn scheduled(event: worker::ScheduledEvent, env: worker::Env, ctx: worker::ScheduleContext) {
    ${own(user, 'event')}
}

`
      : ''
  const list = (crons: string[] = []): string => crons.map((c) => JSON.stringify(c)).join(', ')
  return `#[worker::event(scheduled)]
async fn scheduled(event: worker::ScheduledEvent, env: worker::Env, ctx: worker::ScheduleContext) {
    let own = fyrqo_worker::scheduled(app::app, &BUILD, &event, env.clone(), ctx.clone(), &[${list(jobs.crons)}], &[${list(jobs.others)}]).await;
${user ? `    if own {\n        ${own(user, 'event')}\n    }\n` : '    let _ = own;\n'}}

`
}

/** The `#[event(scheduled)]`, queue dispatch, `pub use` and `FyrqoChannels` items of `lib.rs`. */
function workerItems(
  entries: ReturnType<typeof rustWorkerEntries>,
  channels: boolean,
  jobs?: WorkerJobs,
): string {
  let out = ''
  for (const path of entries.objects) out += `pub use ::${path};\n`
  if (entries.objects.length) out += '\n'
  out += scheduledItem(entries.scheduled, jobs)
  if (entries.queues.length || jobs?.queue) {
    const arms = [
      ...entries.queues.map(
        (q) =>
          `            ${JSON.stringify(q.queue)} => ${own(q.path, '::worker::MessageBatch::from(batch)')},
`,
      ),
      ...(jobs?.queue
        ? [
            `            ${JSON.stringify(jobs.queue)} => ::fyrqo_worker::jobs_queue(crate::app::app, &crate::BUILD, ::worker::MessageBatch::from(batch), env, ctx).await,
`,
          ]
        : []),
    ].join('')
    // One export for every queue: the consumer is picked by the batch's queue name, so each
    // function keeps its own message type.
    out += `mod __fyrqo_queue {
    use ::worker::wasm_bindgen::prelude::wasm_bindgen;

    #[wasm_bindgen(wasm_bindgen = ::worker::wasm_bindgen, wasm_bindgen_futures = ::worker::wasm_bindgen_futures, js_sys = ::worker::js_sys)]
    pub async fn queue(
        batch: ::worker::worker_sys::MessageBatch,
        env: ::worker::Env,
        ctx: ::worker::worker_sys::Context,
    ) -> ::std::result::Result<::worker::wasm_bindgen::JsValue, ::worker::wasm_bindgen::JsValue> {
        let name = ::worker::MessageBatch::<()>::from(batch.clone()).queue();
        let ctx = ::worker::Context::new(ctx);
        let done: ::worker::Result<()> = match name.as_str() {
${arms}            other => Err(::worker::Error::RustError(format!("no #[fyrqo::queue(\\"{other}\\")] consumer"))),
        };
        // A failed batch rejects, so the runtime retries it.
        done.map(|()| ::worker::wasm_bindgen::JsValue::UNDEFINED)
            .map_err(|e| ::worker::js_sys::Error::new(&e.to_string()).into())
    }
}

`
  }
  if (channels)
    out += `/// Channels: one Durable Object per room (RFC 0003 §6).
#[worker::durable_object(websocket)]
pub struct ${CLOUDFLARE_CHANNELS_CLASS}(fyrqo_worker::ChannelsObject);

impl worker::DurableObject for ${CLOUDFLARE_CHANNELS_CLASS} {
    fn new(state: worker::State, env: worker::Env) -> Self {
        Self(fyrqo_worker::ChannelsObject::new(app::app, &BUILD, state, env))
    }
    async fn fetch(&self, req: worker::Request) -> worker::Result<worker::Response> {
        self.0.fetch(req).await
    }
    async fn websocket_message(
        &self,
        ws: worker::WebSocket,
        message: worker::WebSocketIncomingMessage,
    ) -> worker::Result<()> {
        self.0.websocket_message(ws, message).await
    }
    async fn websocket_close(&self, ws: worker::WebSocket, code: usize, reason: String, _clean: bool) -> worker::Result<()> {
        self.0.websocket_close(ws, code, reason).await
    }
    async fn websocket_error(&self, ws: worker::WebSocket, _error: worker::Error) -> worker::Result<()> {
        self.0.websocket_close(ws, 1011, "error".to_string()).await
    }
}
`
  return out
}

/** The generated Worker crate: the app's Rust (`app.rs`) behind `#[event(fetch)]`. */
export function workerCrate(
  crates: string | undefined,
  user: CrateInfo[],
  data: {
    manifest: string
    options: string
    operations?: string
    channels?: string
    jobs?: string
  },
  worker: { channels?: boolean; jobs?: WorkerJobs; builtins?: BuiltinFeatures } = {},
  name = 'fyrqo-worker-app',
): Record<string, string> {
  const entries = rustWorkerEntries(user, !!worker.channels, worker.jobs)
  const items = workerItems(entries, !!worker.channels, worker.jobs)
  const dep = (name: string): string => fyrqoDep(name, crates)
  const userDeps = user
    .map((c) => `${JSON.stringify(c.package)} = { path = ${JSON.stringify(c.dir)} }\n`)
    .join('')
  const file = (p: string | undefined): string =>
    p ? `Some(include_str!(${JSON.stringify(p)}))` : 'None'
  return {
    'Cargo.toml': `# Generated by fyrqo. Do not edit.
[package]
name = ${JSON.stringify(name)}
version = "0.0.0"
edition = "2024"
publish = false

[lib]
crate-type = ["cdylib"]

[dependencies]
fyrqo = ${worker.builtins ? withFeatures(dep('fyrqo'), worker.builtins.fyrqo, false) : dep('fyrqo')}
fyrqo-worker = ${dep('fyrqo-worker')}
worker = { version = ${JSON.stringify(RUST_WORKER_CRATE)}, features = [${RUST_WORKER_FEATURES.map((f) => JSON.stringify(f)).join(', ')}] }
${worker.channels ? '# `#[worker::durable_object]` expands to `wasm_bindgen` paths of the crate itself.\nwasm-bindgen = "0.2"\n' : ''}${userDeps}
[profile.release]
opt-level = "z"
lto = true
codegen-units = 1

[workspace]
${patchSection(dep('fyrqo'), user.length)}`,
    'src/lib.rs': `// Generated by fyrqo. Do not edit.
#[allow(dead_code)]
mod app;

static BUILD: fyrqo_worker::Build = fyrqo_worker::Build {
    manifest: include_str!(${JSON.stringify(data.manifest)}),
    options: include_str!(${JSON.stringify(data.options)}),
    operations: ${file(data.operations)},
    channels: ${file(data.channels)},
    jobs: ${file(data.jobs)},
};

#[worker::event(fetch)]
async fn fetch(
    req: fyrqo_worker::Incoming,
    env: worker::Env,
    ctx: worker::Context,
) -> worker::Result<fyrqo::Response> {
    Ok(fyrqo_worker::fetch(app::app, &BUILD, req, env, ctx).await)
}
${items ? `\n${items}` : ''}`,
  }
}

/** The module `src/worker.ts` is bundled into, next to the Wasm. */
export const RUST_USER_WORKER = 'user.js'

/**
 * The Worker's `index.js`: instantiates the wasm-bindgen output (from workers-rs's module shim),
 * re-exports the Rust and `src/worker.ts` classes, and routes each handler to its side.
 */
export function workerShim(
  snippets: string[],
  rust: RustWorkerExports,
  user?: { classes: string[]; handlers: string[]; file: string },
): string {
  if (user) {
    for (const h of user.handlers)
      if (rust.handlers.includes(h))
        throw new Error(
          `${user.file} exports ${h}, and the Rust crate has #[fyrqo::${h}]: keep one`,
        )
    for (const c of user.classes)
      if (rust.classes.includes(c))
        throw new Error(
          `${user.file} exports class ${c}, and the Rust crate has a #[durable_object] ${c}`,
        )
  }
  const handler = (name: string, args: string, from: string): string =>
    `  ${name}(${args}) {\n    return ${from}.${name}(${args})\n  },\n`
  const event: Record<string, string> = {
    scheduled: 'event, env, ctx',
    queue: 'batch, env, ctx',
    email: 'message, env, ctx',
    tail: 'events, env, ctx',
  }
  let defaults = `  fetch(request, env, ctx) {
    const response = imports.fetch(request, env, ctx)
    // The request ends also when its visitor leaves: others may be waiting for what it began.
    ctx?.waitUntil?.(response.then(() => {}, () => {}))
    return response
  },
`
  for (const h of rust.handlers) defaults += handler(h, event[h] as string, 'imports')
  for (const h of user?.handlers ?? []) defaults += handler(h, event[h] as string, 'user')
  return [
    `import { env } from 'cloudflare:workers'`,
    `import * as imports from './index_bg.js'`,
    `import wasmModule from './index.wasm'`,
    ...(user ? [`import * as user from './${RUST_USER_WORKER}'`] : []),
    ...snippets.map((s, i) => `import * as snippet${i} from './${s}'`),
    '',
    'const instance = new WebAssembly.Instance(wasmModule, {',
    `  './index_bg.js': imports,`,
    ...snippets.map((s, i) => `  './${s}': snippet${i},`),
    '})',
    'imports.__wbg_set_wasm(instance.exports)',
    'instance.exports.__wbindgen_start?.()',
    `imports.__fyrqo_begin(env)`,
    '',
    ...(rust.classes.length ? [`export { ${rust.classes.join(', ')} } from './index_bg.js'`] : []),
    ...(user?.classes.length
      ? [`export { ${user.classes.join(', ')} } from './${RUST_USER_WORKER}'`]
      : []),
    'export default {',
    `${defaults}}`,
    '',
  ].join('\n')
}
