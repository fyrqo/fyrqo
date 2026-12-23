/**
 * Compiles the Rust of the guide, all of it with one `cargo check`:
 *
 * - what `fyrqo build --runtime rust` makes of the TypeScript on the pages that promise both runtimes
 *   (`scripts/guide-samples.ts` reports what the compiler refuses);
 * - the files of the app's crate that a page prints (`title="server/src/lib.rs"`);
 * - the excerpts of Rust, in a crate that has the names they leave to the reader's app.
 *
 * A crate for Cloudflare Workers is checked for their target too, when it is installed.
 *
 *   bun scripts/guide-rust.ts                 every page
 *   bun scripts/guide-rust.ts jobs storage    these pages
 *   bun scripts/guide-rust.ts jobs --keep     leaves the crates in place and says where
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { rustModName } from '../packages/fyrqo/src/compiler/rust/kind.ts'
import {
  type App,
  appsOf,
  build,
  kindOf,
  type Problem,
  promisesRust,
  READER,
  report,
  type Sample,
  samplesOf,
  translate,
} from './guide-samples.ts'

const ROOT = join(import.meta.dir, '..')
const WORKERS = 'wasm32-unknown-unknown'

/** A sample of Rust that shows part of a file, and its file in the crate of the excerpts. */
interface Excerpt {
  sample: Sample
  file: string
}

/** The crates of one page. */
export interface Crates {
  apps: App[]
  excerpts: Excerpt[]
}

/** Lines of an excerpt's file before the excerpt. */
const BEFORE = `#![allow(unused)]
use crate::{reader::*, *};
pub fn sample() -> Result<(), Box<dyn std::error::Error>> {
`

/** Rewrites the manifest of a crate for the one workspace: `edit` gets its text, without its own `[workspace]`. */
function manifest(dir: string, edit: (text: string) => string = (text) => text): void {
  const file = join(dir, 'Cargo.toml')
  writeFileSync(file, edit(readFileSync(file, 'utf8')).replace(/\n\[workspace\][\s\S]*$/, '\n'))
}

const VERSION = /^version = .*$/m
/**
 * A version no other crate of that name has. Every app calls its crate `server`, and Cargo would take what it built for
 * another run, in the same target folder, when that run's files are newer.
 */
const unique = (base: string, i: number): string => `version = "0.1.${i}-${basename(base)}"`

/** Writes the crates of a page: one of each app, the app's own, and one of the excerpts. */
export async function cratesOf(page: string, text: string, base: string): Promise<Crates> {
  const samples = samplesOf(page, text)
  const apps = promisesRust(text, samples) ? appsOf(page, samples, base) : []
  for (const app of apps) {
    await build(app)
    await translate(app)
  }
  const [first] = apps
  const rust = samples.filter((sample) => kindOf(sample) === 'rust' && !sample.title)
  if (!first || !rust.length) return { apps, excerpts: [] }
  const dir = join(first.dir, 'excerpts')
  cpSync(join(READER, 'excerpts'), dir, { recursive: true })
  const excerpts = rust.map((sample) => {
    const file = join(dir, 'src', `line_${sample.line}.rs`)
    writeFileSync(file, `${BEFORE}${sample.code}\nOk(())\n}\n`)
    return { sample, file }
  })
  const modules = rust.map(({ line }) => `mod line_${line};\n`)
  // `fyrqo sync` writes the typed routes of an app that has a crate.
  if (existsSync(join(first.dir, '.fyrqo', 'rust', 'routes.rs')))
    modules.push('fyrqo::routes!();\n')
  writeFileSync(join(dir, 'src', 'lib.rs'), ['mod reader;\n', ...modules].join(''))
  const name = `excerpts-${basename(page, '.md')}`
  manifest(dir, (toml) => toml.replace('"excerpts"', `"${name}"`).replace(VERSION, unique(base, 0)))
  return { apps, excerpts }
}

/** Joins the crates of the pages in one workspace, with the versions this repository locks. */
export function workspace(pages: Crates[], base: string): void {
  const members: string[] = []
  const own: string[] = []
  const workers: string[] = []
  for (const [i, app] of pages.flatMap(({ apps }) => apps).entries()) {
    const compiled = join(app.dir, '.fyrqo', 'rust')
    const crate = join(app.dir, 'server')
    if (existsSync(crate)) {
      own.push(relative(base, crate))
      manifest(crate, (toml) => toml.replace(VERSION, unique(base, i)))
      const code = [...app.files].filter(([path]) => path.startsWith('server/'))
      if (code.some(([, { text }]) => text.includes('worker::'))) workers.push(crate)
      // One that uses the Workers runtime outside a `cfg` is no part of a native server.
      if (code.some(([, { text }]) => /(?<!\w)worker::/.test(text)) && existsSync(compiled))
        manifest(compiled, (toml) => toml.replace(/^"server" = .*$/m, ''))
    }
    if (existsSync(compiled)) {
      manifest(compiled)
      members.push(relative(base, compiled))
    }
    if (existsSync(join(app.dir, 'excerpts')))
      members.push(relative(base, join(app.dir, 'excerpts')))
  }
  const dir = join(base, 'workers')
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'lib.rs'), '')
  writeFileSync(
    join(dir, 'Cargo.toml'),
    `[package]
name = "workers"
version = "0.0.0"
edition = "2024"

[target.'cfg(target_arch = "wasm32")'.dependencies]
${workers.map((path, i) => `own-${i} = { package = "server", path = ${JSON.stringify(path)} }\n`).join('')}`,
  )
  const crates = ['fyrqo', 'fyrqo-macros', 'fyrqo-server', 'fyrqo-worker']
  const local = crates.map(
    (name) => `${name} = { path = ${JSON.stringify(join(ROOT, 'crates', name))} }\n`,
  )
  writeFileSync(
    join(base, 'Cargo.toml'),
    `[workspace]
resolver = "3"
members = ${JSON.stringify(['workers', ...members])}
exclude = ${JSON.stringify(own)}

[patch.crates-io]
${local.join('')}`,
  )
  copyFileSync(join(ROOT, 'Cargo.lock'), join(base, 'Cargo.lock'))
}

interface Span {
  file_name: string
  line_start: number
  is_primary: boolean
}
/** A line of `cargo check --message-format=json`: here only a compiler's message is read. */
interface CargoLine {
  reason: string
  message?: { level: string; message: string; spans: Span[] }
}

/** Where a place in one of the crates comes from: the page and its line. */
function originOf(
  file: string,
  line: number,
  pages: Crates[],
): Omit<Problem, 'reason'> | undefined {
  for (const { apps, excerpts } of pages) {
    const excerpt = excerpts.find((e) => e.file === file)
    if (excerpt) {
      const { page, line: first } = excerpt.sample
      return { page, line: first + line - BEFORE.split('\n').length }
    }
    const app = apps.find(({ dir }) => file.startsWith(`${dir}/`))
    if (!app) continue
    const { page } = app
    const own = app.files.get(relative(app.dir, file))
    if (own) return { page, line: own.piece.line + line - own.before - 1 }
    // The compiled app has a module for each file: `src/jobs/send-receipt.ts` is `m_src_jobs_send_receipt`.
    const above = readFileSync(file, 'utf8').split('\n').slice(0, line).join('\n')
    const [, name] = [...above.matchAll(/^pub mod (m_\w+)/gm)].at(-1) ?? []
    const from = [...app.files].find(([path]) =>
      [rustModName(path), rustModName(path, true)].some((own) => own === name),
    )
    return { page, line: from?.[1].piece.line ?? 1 }
  }
  return undefined
}

/** The errors in what `cargo check --message-format=json` printed, each at its page and line. */
export function errorsIn(output: string, pages: Crates[], base: string): Problem[] {
  const found = new Map<string, Problem>()
  for (const text of output.split('\n')) {
    if (!text.startsWith('{')) continue
    const { message }: CargoLine = JSON.parse(text)
    const span = message?.spans.find((s) => s.is_primary)
    if (message?.level !== 'error' || !span) continue
    const file = resolve(base, span.file_name)
    const reason = `${relative(base, file)}:${span.line_start}: ${message.message}`
    const origin = originOf(file, span.line_start, pages)
    if (!origin) throw new Error(`not from a page: ${reason}`)
    found.set(`${origin.page}:${origin.line}: ${message.message}`, { ...origin, reason })
  }
  return [...found.values()]
}

/** One run of `cargo check` over the workspace in `base`. */
async function cargoCheck(base: string, pages: Crates[], ...flags: string[]): Promise<Problem[]> {
  const proc = Bun.spawn(
    ['cargo', 'check', '--keep-going', '--quiet', '--message-format=json', ...flags],
    {
      cwd: base,
      env: {
        ...process.env,
        // Each run has new crates: what a second build of them could take over is only in the way.
        CARGO_INCREMENTAL: '0',
        CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR ?? join(ROOT, 'target'),
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  const [output, said] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  const problems = errorsIn(output, pages, base)
  // Without an error in a crate, the workspace itself is wrong.
  if ((await proc.exited) !== 0 && !problems.length) throw new Error(`cargo check failed:\n${said}`)
  return problems
}

/** What does not compile in the Rust of the pages. */
export async function checkRust(pages: Map<string, string>, base: string): Promise<Problem[]> {
  const crates: Crates[] = []
  for (const [page, text] of pages) crates.push(await cratesOf(page, text, base))
  workspace(crates, base)
  const problems = await cargoCheck(base, crates, '--workspace')
  const targets = Bun.spawnSync(['rustc', '--print', 'sysroot']).stdout.toString().trim()
  if (existsSync(join(targets, 'lib', 'rustlib', WORKERS)))
    problems.push(...(await cargoCheck(base, crates, '-p', 'workers', '--target', WORKERS)))
  else console.warn(`Rust for Cloudflare Workers is not checked: rustup target add ${WORKERS}`)
  return problems
}

if (import.meta.main) await report(checkRust)
