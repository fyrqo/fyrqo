/**
 * Browser extensions (Manifest V3) for Chrome and Firefox (RFC 0047).
 *
 * The app's pages are made by the build, as for a static site, and then put in the form an extension needs: scripts in
 * files, links to files, and a manifest for each browser. The background and content scripts are compiled like islands.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileFor, staticAdapter } from '#adapters/static'
import { outputFolder, STATIC_OUTPUT } from '#adapters/utils/paths'
import { EXTENSION_ASSETS_PREFIX, EXTENSION_BROWSERS, EXTENSION_DIR } from '#config/defaults-hosts'
import { isRecord } from '#config/guards'
import type { RouteDef } from '#router'
import { extensionPage } from './html.ts'
import { checkManifest, manifestFor, manifestNotes, type Project } from './manifest.ts'
import type { BuiltFiles, ExtensionOptions, ExtensionPages } from './types.ts'
import { zip } from './zip.ts'

export type {
  ContentScript,
  ExtensionBrowser,
  ExtensionOptions,
  ExtensionPages,
  ManifestMembers,
  ManifestValue,
} from './types.ts'

/** What the build gives this target. */
interface Context {
  root: string
  service?: { dir: string }
  outDir: string
  workDir?: string
  clientDir: string
  serverEntry: string
  assetsPrefix?: string
  icons?: { extension?: (dir: string) => Promise<Record<string, string>> }
  browser?: {
    script: (entry: string, out: string, format: 'esm' | 'iife', where: string) => Promise<void>
    styles: (entries: string[], out: string) => Promise<void>
  }
  previews?: unknown
  log: (message: string) => void
}

/** What only a web server reads or answers with. */
const SERVER_FILES = ['_headers', '_redirects', '.nojekyll', '404.html']

/** All files of a folder, with `/` between the names, in one order. */
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) =>
      join(f.parentPath, f.name)
        .slice(dir.length + 1)
        .split('\\')
        .join('/'),
    )
    .sort()

/** `name`, `version` and `description` of the nearest `package.json`: the named app's own, or the project's. */
function projectOf({ root, service }: Context): Project {
  const file = [service?.dir, root]
    .flatMap((dir) => (dir ? [join(dir, 'package.json')] : []))
    .find((f) => existsSync(f))
  const pkg: unknown = file ? JSON.parse(readFileSync(file, 'utf8')) : {}
  if (!isRecord(pkg)) return {}
  const { name, version, description } = pkg
  return {
    ...(typeof name === 'string' ? { name } : {}),
    ...(typeof version === 'string' ? { version } : {}),
    ...(typeof description === 'string' ? { description } : {}),
  }
}

/** The files of the pages the config names, by their place in the browser. */
function pageFiles(pages: ExtensionPages, files: ReadonlySet<string>): ExtensionPages {
  const out: ExtensionPages = {}
  const missing: string[] = []
  for (const place of ['popup', 'options', 'sidePanel', 'newTab', 'devtools'] as const) {
    const path = pages[place]
    if (path === undefined) continue
    const file = fileFor(path, true)
    if (files.has(file)) out[place] = file
    else missing.push(`pages.${place}: '${path}'`)
  }
  if (missing.length > 0) {
    const known = [...files].filter((f) => f.endsWith('.html')).join(', ')
    throw new Error(
      `fyrqo/extension: the build made no page for ${missing.join(' and ')}. It is the path of a page, like '/options'; a page with a parameter needs \`prerender = { entries }\`. The pages it made: ${known || 'none'}`,
    )
  }
  return out
}

/** Puts every page in the form an extension can show. */
function convertPages(out: string, folder: string, log: (message: string) => void): string[] {
  const pages = filesIn(out).filter((f) => f.endsWith('.html'))
  const written = new Set<string>()
  const script = (code: string): string => {
    const name = `${folder}inline-${Bun.hash(code).toString(36)}.js`
    if (!written.has(name)) writeFileSync(join(out, name), code)
    written.add(name)
    return `/${name}`
  }
  mkdirSync(join(out, folder), { recursive: true })
  for (const page of pages) {
    const file = join(out, page)
    const { html, problems } = extensionPage(
      readFileSync(file, 'utf8'),
      script,
      `/${folder}pages.js`,
    )
    writeFileSync(file, html)
    for (const problem of problems) log(`extension: ${page}: ${problem}`)
  }
  return pages
}

/** The scripts of the extension that are on no page of the app. */
async function writeScripts(
  ctx: Context,
  options: ExtensionOptions,
  out: string,
  folder: string,
  pages: readonly string[],
): Promise<Pick<BuiltFiles, 'background' | 'content'>> {
  const { browser } = ctx
  if (!browser)
    throw new Error('fyrqo/extension: made by `fyrqo build`, which compiles its scripts.')
  const source = (path: string, where: string): string => {
    const file = join(ctx.root, path)
    if (!existsSync(file))
      throw new Error(`fyrqo/extension: ${where}: no file ${path} in the project`)
    return file
  }
  const own = (name: string): string => {
    if (existsSync(join(out, name)))
      throw new Error(
        `fyrqo/extension: the build writes ${name}, and \`public/\` has a file of that name`,
      )
    return name
  }
  // The names of the pages are in the script: a page of an extension can't ask a server for them.
  const links = join(ctx.workDir ?? ctx.outDir, 'cache', 'extension', 'pages.ts')
  mkdirSync(dirname(links), { recursive: true })
  const module = join(dirname(fileURLToPath(import.meta.url)), 'page-links.ts')
  writeFileSync(
    links,
    `import { pageLinks } from ${JSON.stringify(module)}\npageLinks(${JSON.stringify(pages.map((p) => `/${p}`))})\n`,
  )
  await browser.script(links, join(out, folder, 'pages.js'), 'iife', 'the links between pages')
  const content: BuiltFiles['content'] = []
  for (const [i, script] of (options.content ?? []).entries()) {
    const where = `content[${i}]`
    const name = `${folder}content-${i}-${basename(script.entry, extname(script.entry))}`
    const js = own(`${name}.js`)
    await browser.script(source(script.entry, `${where}.entry`), join(out, js), 'iife', where)
    const sheets = (script.css ?? []).map((file) => source(file, `${where}.css`))
    const css = sheets.length > 0 ? own(`${name}.css`) : undefined
    if (css) await browser.styles(sheets, join(out, css))
    content.push({ script, js, ...(css ? { css } : {}) })
  }
  if (!options.background) return { content }
  // In the root: a service worker's scope is its folder.
  const background = own('background.js')
  const entry = source(options.background, 'background')
  await browser.script(entry, join(out, background), 'esm', 'background')
  return { content, background }
}

/** The page the browser opens with its developer tools: it adds the app's page as a panel. */
function writeDevtools(out: string, folder: string, title: string, files: BuiltFiles): string {
  const icon = files.icons?.[32] ?? ''
  const panel = [title, icon && `/${icon}`, `/${files.pages.devtools ?? ''}`]
  const page = `${folder}devtools`
  writeFileSync(
    join(out, `${page}.js`),
    `chrome.devtools.panels.create(${panel.map((p) => JSON.stringify(p)).join(', ')})\n`,
  )
  writeFileSync(
    join(out, `${page}.html`),
    `<!doctype html><meta charset="utf-8"><script src="/${page}.js"></script>\n`,
  )
  return `${page}.html`
}

interface Entry {
  routes: RouteDef[]
  channels?: Record<string, unknown>
}

/** What an extension does not have of the app, or has as it was during the build. */
function sayFrozen({ routes, channels }: Entry, log: (message: string) => void): void {
  const loaded = routes
    .filter((r) => r.page && [r.page, ...r.layouts].some((m) => m.loader !== undefined))
    .map((r) => r.pattern)
  if (loaded.length > 0)
    log(
      `extension: these pages keep the data their loaders gave this build: ${loaded.join(', ')}. For live data, call your server from an island and name it in \`hostPermissions\``,
    )
  const names = Object.keys(channels ?? {})
  if (names.length > 0)
    log(`extension: no realtime channels (${names.join(', ')}): they need a server`)
}

/** Chrome refuses a folder with such a name; only `_locales` is its own. */
function checkNames(out: string): void {
  const names = readdirSync(out).filter((name) => name.startsWith('_') && name !== '_locales')
  if (names.length > 0)
    throw new Error(
      `fyrqo/extension: Chrome loads no extension with ${names.join(', ')}: names that start with "_" are its own. Rename the route or the file in \`public/\` (or \`assetsPrefix\`).`,
    )
}

const kilobytes = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`

/** The browser extension target: the app's pages, a background script and content scripts. Used as `adapter`. */
export function extension(options: ExtensionOptions = {}): {
  name: string
  serverTarget: 'node'
  options: ExtensionOptions
  runtimes: ['ts']
  assetsPrefix: string
  pageFiles: true
  build: (ctx: Context) => Promise<void>
} {
  const browsers = [...new Set(options.browsers ?? EXTENSION_BROWSERS)]
  const [first, ...others] = browsers
  if (!first) throw new Error('fyrqo/extension: `browsers` names none. Leave it out for all.')
  const dir = options.dir ?? EXTENSION_DIR
  const pages = posix.join(dir, first)
  // Where `fyrqo preview` finds the pages.
  const output = { [STATIC_OUTPUT]: pages }
  return {
    ...output,
    name: 'fyrqo/extension',
    options,
    serverTarget: 'node',
    runtimes: ['ts'],
    assetsPrefix: EXTENSION_ASSETS_PREFIX,
    pageFiles: true,
    async build(ctx) {
      const { log } = ctx
      const base = outputFolder(ctx.outDir, dir, 'fyrqo/extension')
      rmSync(base, { recursive: true, force: true })
      // Link previews are for sites.
      const { previews: _, ...site } = ctx
      await staticAdapter({ dir: pages }).build(site)
      const out = join(base, first)
      for (const name of SERVER_FILES) rmSync(join(out, name), { force: true })
      checkNames(out)
      const folder = (ctx.assetsPrefix ?? EXTENSION_ASSETS_PREFIX).slice(1)
      const made = new Set(filesIn(out))
      const shown = pageFiles(options.pages ?? {}, made)
      const icons = await ctx.icons?.extension?.(join(out, folder, 'icons'))
      const converted = convertPages(out, folder, log)
      const files: BuiltFiles = {
        pages: shown,
        ...(icons
          ? {
              icons: Object.fromEntries(
                Object.entries(icons).map(([size, name]) => [size, `${folder}icons/${name}`]),
              ),
            }
          : {}),
        ...(await writeScripts(ctx, options, out, folder, converted)),
      }
      const project = projectOf(ctx)
      if (shown.devtools) {
        const name = options.manifest?.name ?? project.name
        files.devtools = writeDevtools(out, folder, String(name ?? ''), files)
      }
      const entry: Entry = await import(ctx.serverEntry)
      sayFrozen(entry, log)
      for (const browser of others) cpSync(out, join(base, browser), { recursive: true })
      for (const browser of browsers) {
        const manifest = manifestFor(browser, { project, options, files })
        checkManifest(browser, manifest)
        const own = join(base, browser)
        writeFileSync(join(own, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
        const packed = zip(
          filesIn(own).map((name) => ({ name, data: readFileSync(join(own, name)) })),
        )
        writeFileSync(`${own}.zip`, packed)
        const at = relative(ctx.root, own)
        log(
          `extension: ${browser}: ${at}/ (load it unpacked), ${at}.zip ${kilobytes(packed.length)}`,
        )
        for (const note of manifestNotes(browser, manifest)) log(`extension: ${browser}: ${note}`)
      }
    },
  }
}
