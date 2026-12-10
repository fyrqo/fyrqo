/**
 * Typed bindings for Rust (RFC 0003 §7): `.fyrqo/rust/bindings.rs`, one accessor per binding of
 * the app's `wrangler.jsonc` (included with `fyrqo_worker::bindings!();`), and
 * `.fyrqo/cloudflare/bindings.json` (name → kind), which the TS → Rust compiler reads to map
 * `platform.env.X` calls.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CLOUDFLARE_ASSETS_BINDING } from '@fyrqo/config/defaults'
import { type AppConfig, type WranglerConfig, WranglerConfigError } from './config.ts'

/** A binding's kind, as `bindings.json` records it. */
export type BindingKind =
  | 'kv'
  | 'd1'
  | 'r2'
  | 'queue'
  | 'durable_object'
  | 'service'
  | 'ai'
  | 'hyperdrive'
  | 'analytics_engine'
  | 'send_email'
  | 'rate_limiter'
  | 'secret_store'
  | 'assets'
  | 'var'
  | 'secret'
  | 'other'

export interface Binding {
  name: string
  kind: BindingKind
  /** What it points at (database, bucket, queue, class…), for the doc comment. */
  target?: string
  /** For `other`: the config key it came from (`images`, `workflows`…). */
  source?: string
}

/** Kind → the `worker::Env` method and the type it returns (workers-rs 0.9). */
const RUST: Record<
  Exclude<BindingKind, 'other'>,
  { method: string; type: string; what: string }
> = {
  kv: { method: 'kv', type: 'KvStore', what: 'KV namespace' },
  d1: { method: 'd1', type: 'D1Database', what: 'D1 database' },
  r2: { method: 'bucket', type: 'Bucket', what: 'R2 bucket' },
  queue: { method: 'queue', type: 'Queue', what: 'Queue producer' },
  durable_object: {
    method: 'durable_object',
    type: 'ObjectNamespace',
    what: 'Durable Object namespace',
  },
  service: { method: 'service', type: 'Fetcher', what: 'Service binding' },
  ai: { method: 'ai', type: 'Ai', what: 'Workers AI' },
  hyperdrive: { method: 'hyperdrive', type: 'Hyperdrive', what: 'Hyperdrive' },
  analytics_engine: {
    method: 'analytics_engine',
    type: 'AnalyticsEngineDataset',
    what: 'Analytics Engine dataset',
  },
  send_email: { method: 'send_email', type: 'SendEmail', what: 'Email sender' },
  rate_limiter: { method: 'rate_limiter', type: 'RateLimiter', what: 'Rate limiter' },
  secret_store: { method: 'secret_store', type: 'SecretStore', what: 'Secrets Store secret' },
  assets: { method: 'assets', type: 'Fetcher', what: 'Static assets' },
  var: { method: 'var', type: 'Var', what: 'Var' },
  secret: { method: 'secret', type: 'Secret', what: 'Secret' },
}

const records = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
    : []
const record = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** Keys of a dotenv file (`.dev.vars`, `.env`). */
export function dotenvKeys(text: string): string[] {
  const keys: string[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=/.exec(line)
    if (m) keys.push(m[1] as string)
  }
  return keys
}

/** Every binding of a (flattened) config; `secretNames` from `.dev.vars` and `secrets.required`. */
export function collectBindings(config: WranglerConfig, secretNames: string[] = []): Binding[] {
  const out: Binding[] = []
  const add = (name: unknown, kind: BindingKind, target?: unknown, source?: string): void => {
    if (typeof name !== 'string' || !name) return
    const t = str(target)
    out.push({ name, kind, ...(t ? { target: t } : {}), ...(source ? { source } : {}) })
  }
  for (const b of records(config.kv_namespaces)) add(b.binding, 'kv')
  for (const b of records(config.d1_databases)) add(b.binding, 'd1', b.database_name)
  for (const b of records(config.r2_buckets)) add(b.binding, 'r2', b.bucket_name)
  for (const b of records(record(config.queues)?.producers)) add(b.binding, 'queue', b.queue)
  for (const b of records(record(config.durable_objects)?.bindings))
    add(b.name, 'durable_object', b.class_name)
  for (const b of records(config.services)) add(b.binding, 'service', b.service)
  add(record(config.ai)?.binding, 'ai')
  for (const b of records(config.hyperdrive)) add(b.binding, 'hyperdrive')
  for (const b of records(config.analytics_engine_datasets))
    add(b.binding, 'analytics_engine', b.dataset)
  for (const b of records(config.send_email)) add(b.name, 'send_email')
  for (const b of records(config.ratelimits)) add(b.name, 'rate_limiter')
  for (const b of records(config.secrets_store_secrets))
    add(b.binding, 'secret_store', b.secret_name)
  // Fyrqo's assets binding (Workers): the static files.
  if (!('pages_build_output_dir' in config))
    add(str(record(config.assets)?.binding) ?? CLOUDFLARE_ASSETS_BINDING, 'assets')
  // No typed accessor in workers-rs 0.9: `get_binding::<T>()`.
  add(record(config.images)?.binding, 'other', undefined, 'images')
  add(record(config.browser)?.binding, 'other', undefined, 'browser')
  add(record(config.version_metadata)?.binding, 'other', undefined, 'version_metadata')
  for (const key of [
    'workflows',
    'vectorize',
    'dispatch_namespaces',
    'mtls_certificates',
    'pipelines',
  ] as const)
    for (const b of records(config[key])) add(b.binding, 'other', b.name, key)
  for (const name of Object.keys(record(config.vars) ?? {})) add(name, 'var')
  const required = record(config.secrets)?.required
  const secrets = new Set([
    ...secretNames,
    ...(Array.isArray(required) ? required.filter((s): s is string => typeof s === 'string') : []),
  ])
  for (const name of [...secrets].sort()) if (!out.some((b) => b.name === name)) add(name, 'secret')
  return out
}

const KEYWORDS = new Set(
  (
    'as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return ' +
    'static struct super trait true type unsafe use where while async await dyn abstract become box do final macro ' +
    'override priv typeof unsized virtual yield try gen'
  ).split(' '),
)

/** A binding name as a Rust method name: snake case, keywords escaped. */
export function methodName(name: string): string {
  const snake = name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
  const safe = /^[0-9]/.test(snake) || !snake ? `b_${snake}` : snake
  if (safe === 'self' || safe === 'super' || safe === 'crate') return `${safe}_`
  return KEYWORDS.has(safe) ? `r#${safe}` : safe
}

/** The Rust source of `bindings.rs`. */
export function bindingsRs(bindings: Binding[], source: string): string {
  const seen = new Map<string, string>()
  let body = ''
  for (const b of bindings) {
    const method = methodName(b.name)
    const clash = seen.get(method)
    if (clash)
      throw new WranglerConfigError(
        `${source}: bindings "${clash}" and "${b.name}" both become bindings.rs method ${method}(); rename one`,
      )
    seen.set(method, b.name)
    const name = JSON.stringify(b.name)
    if (b.kind === 'other') {
      body += `    /// \`${b.name}\` (${b.source}${b.target ? `: ${b.target}` : ''}): no typed accessor in workers-rs 0.9.\n`
      body += `    pub fn ${method}<T: ::fyrqo_worker::worker::EnvBinding>(&self) -> ::fyrqo_worker::worker::Result<T> {\n        self.0.get_binding(${name})\n    }\n`
      continue
    }
    const r = RUST[b.kind]
    body += `    /// ${r.what} \`${b.name}\`${b.target ? ` (${b.target})` : ''}.\n`
    body += `    pub fn ${method}(&self) -> ::fyrqo_worker::worker::Result<::fyrqo_worker::worker::${r.type}> {\n        self.0.${r.method}(${name})\n    }\n`
  }
  return `// Generated by fyrqo sync from ${source}. Do not edit.
// Included by \`fyrqo_worker::bindings!();\`.

/// The Worker's bindings, typed: \`Bindings(env).kv()\`.
#[allow(dead_code)]
pub struct Bindings<'a>(pub &'a ::fyrqo_worker::worker::Env);

#[allow(dead_code, clippy::needless_lifetimes)]
impl Bindings<'_> {
${body}}
`
}

/** `bindings.json`: name → kind, for the compiler. */
export const bindingsJson = (bindings: Binding[]): string =>
  `${JSON.stringify(Object.fromEntries(bindings.map((b) => [b.name, b.kind])), null, 2)}\n`

const writeIfChanged = (file: string, text: string): void => {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/** Writes `.fyrqo/rust/bindings.rs` and `.fyrqo/cloudflare/bindings.json` for the app's config. */
export function writeRustBindings(
  root: string,
  app: AppConfig,
  secretFiles: string[],
  source: string,
): Binding[] {
  const secretNames = secretFiles.flatMap((f) => dotenvKeys(readFileSync(f, 'utf8')))
  const bindings = collectBindings(app.config, secretNames)
  writeIfChanged(join(root, '.fyrqo', 'rust', 'bindings.rs'), bindingsRs(bindings, source))
  writeIfChanged(join(root, '.fyrqo', 'cloudflare', 'bindings.json'), bindingsJson(bindings))
  return bindings
}
