/**
 * `fyrqo tauri init`: scaffolds `src-tauri` for a Fyrqo app (Tauri 2, desktop and mobile).
 * With the Rust runtime the app embeds the server: a custom `fyrqo` scheme answers page and
 * API requests, and three commands carry realtime channels over IPC.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { deflateSync } from 'node:zlib'
import pkg from '../../../package.json' with { type: 'json' }

/** The crates are released in lockstep with this package: the same version, pinned exactly. */
const CRATE_DEP = JSON.stringify(`=${pkg.version}`)

export interface InitOptions {
  /** The app's root (where fyrqo.config.ts is). */
  root: string
  /** Product name. */
  name: string
  /** Reverse-DNS app id, e.g. `com.example.notes`. */
  identifier: string
  runtime: 'ts' | 'rust'
  /** Build output dir (`dist`). */
  outDir: string
  /** The `tauri()` output dir under `outDir`. Default `tauri`. */
  dir?: string
  /** `fyrqo dev` URL. */
  devUrl: string
  /** The app's `#[fyrqo::export]` crates (linked into the app with the Rust runtime). */
  crates?: { package: string; dir: string }[]
  /** `fyrqo` crate dependency (a version, or `{ path = … }` in this repo). */
  fyrqoDep?: string
  /** `fyrqo-tauri` crate dependency. */
  fyrqoTauriDep?: string
  /** Project dir name. Default `src-tauri`. */
  tauriDir?: string
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * A placeholder app icon (a rounded square in Fyrqo orange, 256×256 RGBA PNG): Tauri needs
 * `icons/icon.png` to compile. Replace it with `bunx @tauri-apps/cli icon your-icon.png`.
 */
export function placeholderIcon(
  size = 256,
  rgb: [number, number, number] = [0xff, 0x6a, 0x00],
): Uint8Array {
  const radius = size * 0.22
  const raw = new Uint8Array(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1)
    for (let x = 0; x < size; x++) {
      // Distance outside the inner square of the rounded corners decides coverage.
      const dx = Math.max(radius - x - 0.5, x + 0.5 - (size - radius), 0)
      const dy = Math.max(radius - y - 0.5, y + 0.5 - (size - radius), 0)
      const alpha = Math.max(0, Math.min(1, radius - Math.hypot(dx, dy) + 0.5))
      raw.set([...rgb, Math.round(alpha * 255)], row + 1 + x * 4)
    }
  }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
  }
  const ihdr = new Uint8Array(13)
  new DataView(ihdr.buffer).setUint32(0, size)
  new DataView(ihdr.buffer).setUint32(4, size)
  ihdr.set([8, 6, 0, 0, 0], 8) // 8-bit RGBA
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array()),
  ]
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    png.set(p, at)
    at += p.length
  }
  return png
}

const crateName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'app'

export function tauriFiles(o: InitOptions): Record<string, string> {
  const tauriDir = join(o.root, o.tauriDir ?? 'src-tauri')
  const out = join(o.outDir, o.dir ?? 'tauri')
  const rel = (p: string): string => relative(tauriDir, p).replaceAll('\\', '/')
  const rust = o.runtime === 'rust'
  const pkg = `${crateName(o.name)}-app`
  const userDeps = (o.crates ?? [])
    .map((c) => `${JSON.stringify(c.package)} = { path = ${JSON.stringify(rel(c.dir))} }\n`)
    .join('')
  const conf = {
    $schema: 'https://schema.tauri.app/config/2',
    productName: o.name,
    version: '0.1.0',
    identifier: o.identifier,
    build: {
      frontendDist: rel(rust ? join(out, 'frontend') : out),
      devUrl: o.devUrl,
      beforeDevCommand: 'bun run dev',
      beforeBuildCommand: 'bun run build',
    },
    app: {
      // The Rust runtime opens its window in code (on the fyrqo:// scheme).
      windows: rust ? [] : [{ title: o.name, width: 1024, height: 768 }],
      security: { csp: null },
    },
    bundle: {
      active: true,
      targets: 'all',
      icon: ['icons/icon.png'],
      ...(rust ? { resources: { [`${rel(join(out, 'fyrqo'))}/`]: 'fyrqo/' } } : {}),
    },
  }
  const capability = {
    $schema: '../gen/schemas/desktop-schema.json',
    identifier: 'default',
    description: 'The main window.',
    windows: ['main'],
    ...(rust ? { remote: { urls: ['fyrqo://localhost/*', 'http://fyrqo.localhost/*'] } } : {}),
    permissions: ['core:default', 'core:app:allow-exit'],
  }
  const libTs = `// Generated by \`fyrqo tauri init\` (TS runtime: static pages in the WebView).
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
`
  const libRust = `// Generated by \`fyrqo tauri init\` (Rust runtime embedded: pages, API and realtime in-process).
// \`fyrqo build\` writes the app's generated routes to ${rel(join(out, 'app.rs'))}.
#[path = ${JSON.stringify(`../${rel(join(out, 'app.rs'))}`)}]
#[allow(dead_code)]
mod app;

use std::sync::Arc;
use tauri::Manager;
use tauri::ipc::Channel;

struct Fyrqo {
    handler: Arc<fyrqo_tauri::Handler>,
    bridge: Arc<fyrqo_tauri::Bridge>,
}

#[tauri::command]
async fn fyrqo_open(
    state: tauri::State<'_, Fyrqo>,
    name: String,
    url: String,
    on_frame: Channel<String>,
) -> Result<u64, String> {
    state
        .bridge
        .open(&state.handler, &name, &url, move |frame| {
            let _ = on_frame.send(frame);
        })
        .await
        .map_err(|refused| refused.problem)
}

#[tauri::command]
async fn fyrqo_send(state: tauri::State<'_, Fyrqo>, id: u64, frame: String) -> Result<(), String> {
    state.bridge.message(&state.handler, id, &frame).await;
    Ok(())
}

#[tauri::command]
async fn fyrqo_close(state: tauri::State<'_, Fyrqo>, id: u64) -> Result<(), String> {
    state.bridge.close(id).await;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dist = fyrqo_tauri::dist_in(&app.path().resource_dir()?);
            let handler = fyrqo_tauri::Handler::load(app::app(), &dist)?;
            app.manage(Fyrqo { handler: Arc::new(handler), bridge: Arc::new(fyrqo_tauri::Bridge::new()) });
            // \`tauri dev\` shows the TS dev server (devUrl); builds show the embedded app.
            #[cfg(dev)]
            let url = tauri::WebviewUrl::App("index.html".into());
            #[cfg(not(dev))]
            let url = tauri::WebviewUrl::CustomProtocol(fyrqo_tauri::start_url().parse()?);
            tauri::WebviewWindowBuilder::new(app, "main", url)
                .title(${JSON.stringify(o.name)})
                .inner_size(1024.0, 768.0)
                .build()?;
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol(fyrqo_tauri::SCHEME, |ctx, request, responder| {
            let handler = ctx.app_handle().state::<Fyrqo>().handler.clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(handler.respond(request).await);
            });
        })
        .invoke_handler(tauri::generate_handler![fyrqo_open, fyrqo_send, fyrqo_close])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
`
  return {
    'Cargo.toml': `[package]
name = ${JSON.stringify(pkg)}
version = "0.1.0"
edition = "2024"
publish = false

[lib]
name = "app_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = [] }
${rust ? `fyrqo = ${o.fyrqoDep ?? CRATE_DEP}\nfyrqo-tauri = ${o.fyrqoTauriDep ?? CRATE_DEP}\n${userDeps}` : ''}
[workspace]
`,
    'build.rs': 'fn main() {\n    tauri_build::build()\n}\n',
    'src/main.rs': `// Hides the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    app_lib::run()
}
`,
    'src/lib.rs': rust ? libRust : libTs,
    'tauri.conf.json': `${JSON.stringify(conf, null, 2)}\n`,
    'capabilities/default.json': `${JSON.stringify(capability, null, 2)}\n`,
    '.gitignore': '/target/\n/gen/schemas\n',
  }
}

/** Writes `src-tauri`; refuses to overwrite an existing one. Returns the written paths. */
export function tauriInit(o: InitOptions): string[] {
  const tauriDir = join(o.root, o.tauriDir ?? 'src-tauri')
  if (existsSync(join(tauriDir, 'tauri.conf.json')))
    throw new Error(`${relative(o.root, tauriDir)} already exists; delete it to start over.`)
  const written: string[] = []
  for (const [name, text] of Object.entries(tauriFiles(o))) {
    const file = join(tauriDir, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    written.push(relative(o.root, file))
  }
  const icon = join(tauriDir, 'icons', 'icon.png')
  if (!existsSync(icon)) {
    mkdirSync(dirname(icon), { recursive: true })
    writeFileSync(icon, placeholderIcon())
    written.push(relative(o.root, icon))
  }
  return written
}
