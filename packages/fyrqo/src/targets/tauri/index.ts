/**
 * Desktop and mobile apps with Tauri 2.
 *
 * - TS runtime: the app is built as static files (adapter-static) into Tauri's `frontendDist`;
 *   server routes, if any, run on a remote server you deploy separately.
 * - Rust runtime (`backend: { runtime: 'rust' }`): the whole app (pages, loaders, API, realtime)
 *   runs inside the app through `fyrqo-tauri`, on a custom `fyrqo://` scheme. Offline, no server.
 *
 * `fyrqo tauri init` scaffolds `src-tauri` to match; `fyrqo dev` is Tauri's `devUrl`.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { staticAdapter } from '#adapters/static'
import { outputFolder, STATIC_OUTPUT } from '#adapters/utils/paths'
import { TAURI_ANDROID_BODY } from '#config/defaults-hosts'

export interface TauriOptions {
  /** Output directory relative to `outDir`. Default `tauri`. */
  dir?: string
  /** The Tauri project. Default `src-tauri`. */
  tauriDir?: string
}

interface Context {
  service?: { dir: string }
  root: string
  outDir: string
  clientDir: string
  serverEntry: string
  prerendered?: string[]
  backend?: { runtime: 'ts' | 'rust' }
  rust?: { binary: string; appRs?: string }
  /** With `icon` in the config: writes Tauri's icons (desktop, and mobile projects that exist). */
  icons?: { tauri: (tauriDir: string) => Promise<string[]> }
  log: (message: string) => void
}

/** What the window loads before the Rust runtime takes over (it opens `fyrqo://localhost/`). */
const PLACEHOLDER = '<!doctype html><meta charset="utf-8"><title>Loading…</title>\n'

/** Whether the build is for Android: Tauri tells its `beforeBuildCommand`; on its own, a build looks for the project. */
function forAndroid(tauriDir: string): boolean {
  const platform = process.env.TAURI_ENV_PLATFORM
  if (platform !== undefined) return platform.startsWith('android')
  return existsSync(join(tauriDir, 'gen', 'android'))
}

/** The Tauri target: the app's pages and its Rust runtime in a desktop or mobile window. Used as `adapter` in the config. */
export function tauri(options: TauriOptions = {}): {
  name: string
  serverTarget: 'node'
  options: TauriOptions
  runtimes: ['ts', 'rust']
  build: (ctx: Context) => Promise<void>
} {
  // Where `fyrqo preview` finds the pages of the TypeScript runtime.
  const output = { [STATIC_OUTPUT]: options.dir ?? 'tauri' }
  return {
    ...output,
    name: 'fyrqo/tauri',
    options,
    serverTarget: 'node',
    runtimes: ['ts', 'rust'],
    async build(ctx) {
      const dir = options.dir ?? 'tauri'
      const out = join(ctx.outDir, dir)
      const tauriDir = options.tauriDir
        ? join(ctx.root, options.tauriDir)
        : join(ctx.service?.dir ?? ctx.root, 'src-tauri')
      if (ctx.backend?.runtime !== 'rust') {
        await staticAdapter({ dir }).build(ctx)
        ctx.log(
          `tauri: frontendDist ${relative(ctx.root, out)} (static: pages keep the data this build read; server routes need a remote API)`,
        )
      } else {
        if (!ctx.rust?.appRs || !existsSync(ctx.rust.appRs))
          throw new Error('fyrqo/tauri: the embedded app needs `fyrqo build --runtime rust`.')
        // Emptied first: it must be a folder of its own inside outDir.
        rmSync(outputFolder(ctx.outDir, dir, 'fyrqo/tauri'), { recursive: true, force: true })
        // Bundled as a Tauri resource: fyrqo/client (static files) + fyrqo/server/*.json.
        const bundled = join(out, 'fyrqo')
        cpSync(ctx.clientDir, join(bundled, 'client'), { recursive: true })
        mkdirSync(join(bundled, 'server'), { recursive: true })
        const server = join(ctx.outDir, 'server')
        for (const f of readdirSync(server).filter((f) => f.endsWith('.json')))
          copyFileSync(join(server, f), join(bundled, 'server', f))
        mkdirSync(join(out, 'frontend'), { recursive: true })
        writeFileSync(join(out, 'frontend', 'index.html'), PLACEHOLDER)
        // src-tauri compiles the generated routes (`#[path] mod app;`).
        copyFileSync(ctx.rust.appRs, join(out, 'app.rs'))
        ctx.log(`tauri: embedded Rust app in ${relative(ctx.root, out)} (resources: fyrqo/)`)
        if (forAndroid(tauriDir)) ctx.log(`tauri: ${TAURI_ANDROID_BODY}`)
      }
      if (existsSync(tauriDir) && ctx.icons) {
        const icons = await ctx.icons.tauri(tauriDir)
        ctx.log(`tauri: ${icons.length} icons from \`icon\` in fyrqo.config.ts`)
      }
      if (!existsSync(tauriDir))
        ctx.log('tauri: no src-tauri yet: run `fyrqo tauri init`, then `bunx tauri dev`')
      else ctx.log('tauri: `bunx tauri build` (desktop), `bunx tauri android|ios build` (mobile)')
    },
  }
}
