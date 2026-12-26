/**
 * Checks every sample of the guide (`docs/guide`), so what a reader copies works. The language of a fence says what
 * it holds:
 *
 * - **code** (`ts`, `tsx`): files of an app. Each page has an app of its own: the starter, a few modules every reader
 *   has (`READER`), and the page's samples at the paths they name, in a title or in a comment above the code
 *   (`// src/hooks.ts`). `fyrqo sync`, `fyrqo build` and the type check of the starter must pass there. When a page
 *   shows a path twice, a second app has the second version, and a sample holds when it holds in one of them.
 * - **commands** (`sh`, `bash`): the shell can read them, and their scripts, subcommands and flags exist.
 * - **data** (`json`, `yaml`, `toml`, …): it parses. With a path it is a file of the page's app too. Duoryn's compiler
 *   is not in CI: the page's app has a stand-in, which knows the types of the page's file.
 * - **Rust**: files of the app's crate, or excerpts. `scripts/guide-rust.ts` compiles them.
 * - **output** (`text`, `http`, or no language): what a program prints or sends, or a drawing. Nothing to check.
 *
 * A sample with its path in the title is that file, whole: it imports everything it uses, and a page or a layout has its
 * component. Another one is an excerpt: its names come from an earlier sample of the page, from `fyrqo` or from the
 * reader's app, and the check adds those imports.
 *
 * A page whose description says "both runtimes" or "Rust", or that shows Rust, promises that its TypeScript compiles to
 * Rust too, so its samples also go through that compiler.
 *
 * A sample that cannot hold yet says why in a comment above it: `<!-- not checked: needs a Docker daemon -->`, or
 * `<!-- TypeScript runtime only: files are text in Rust -->`, which the page also tells its reader. It stays in its app,
 * since others can build on it. What is wrong in it is not reported, and that nothing is wrong any more is.
 *
 *   bun scripts/guide-samples.ts                every page
 *   bun scripts/guide-samples.ts jobs storage   these pages
 *   bun scripts/guide-samples.ts jobs --keep    leaves the apps in place and says where
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { run } from '../packages/fyrqo/src/cli/cli.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { writeRustCrate } from '../packages/fyrqo/src/cli/rust.ts'
import { buildDeclarations } from './api-docs.ts'
import { commandProblems, dataProblem, nameProblems } from './guide-commands.ts'
import { hasDefault, type Names, readerNames, withImports } from './guide-excerpts.ts'

const ROOT = join(import.meta.dir, '..')
export const GUIDE = join(import.meta.dir, '..', 'docs', 'guide')
/**
 * The reader's own modules, which the samples import: a small shop with a blog in `app/`, and what only one page needs
 * in `pages/`. `excerpts/` is the crate around its excerpts of Rust.
 */
export const READER = join(
  import.meta.dir,
  '..',
  'packages',
  'fyrqo',
  'test',
  'cli',
  'fixtures',
  'guide-app',
)
const STARTER = join(import.meta.dir, '..', 'packages', 'create-fyrqo', 'template')

export type Kind = 'code' | 'command' | 'data' | 'rust' | 'output'

const KINDS: Record<string, Kind> = {
  ts: 'code',
  tsx: 'code',
  sh: 'command',
  bash: 'command',
  json: 'data',
  jsonc: 'data',
  yaml: 'data',
  toml: 'data',
  dockerfile: 'data',
  js: 'data',
  css: 'data',
  html: 'data',
  po: 'data',
  duoryn: 'data',
  rust: 'rust',
  http: 'output',
  text: 'output',
  txt: 'output',
  '': 'output',
}

/** A fence of a page of the guide. */
export interface Sample {
  page: string
  /** The page's line of the first line of code. */
  line: number
  lang: string
  title: string
  code: string
  /** What the comment above it says it cannot do yet: hold at all, or on the Rust runtime. */
  mark?: 'not checked' | 'TypeScript runtime only'
}

/** What is wrong with a sample: `line` is the page's. */
export interface Problem {
  page: string
  line: number
  reason: string
}

export const kindOf = (sample: Sample): Kind | undefined => KINDS[sample.lang]

/** The fences of a page, without the API reference, which is generated and shows signatures. */
export function samplesOf(page: string, text: string): Sample[] {
  const lines = text.split('\n')
  const found: Sample[] = []
  let generated = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (line.startsWith('<!-- api:')) generated = line.startsWith('<!-- api:start')
    const [, indent = '', ticks, lang = '', info = ''] = /^( *)(`{3,})(\S*) *(.*)$/.exec(line) ?? []
    if (!ticks) continue
    const above = lines[i - 1] ?? ''
    const from = i + 1
    do i++
    while (i < lines.length && lines[i]?.trim() !== ticks)
    if (generated) continue
    const code = lines
      .slice(from, i)
      .map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l))
    const mark = /^ *<!-- (not checked|TypeScript runtime only): .+ -->$/.exec(above)?.[1]
    found.push({
      page,
      line: from + 1,
      lang,
      title: /title="([^"]+)"/.exec(info)?.[1] ?? '',
      code: code.join('\n'),
      ...(mark === 'not checked' || mark === 'TypeScript runtime only' ? { mark } : {}),
    })
  }
  return found
}

/** A file of a page's app: a sample, or the part of one under a comment with its path. */
export interface Piece {
  page: string
  path: string
  /** The page's line of its first line. */
  line: number
  code: string
  mark: Sample['mark']
}

const PATH = /^[\w@./()[\]+-]*\.\w+$/
/** `// src/hooks.ts`, also with words after it: `// src/hooks.ts: the other half`. */
const NAMED = /^\/\/ ((?:[\w@.()[\]+-]+\/)*[\w@.()[\]+-]+\.(?:d\.ts|tsx?))(?:[ :,(].*)?$/

/** Where a sample that names no path goes, by what it exports: only a route file has a `loader` or a `GET`. */
function placeOf({ code, lang, line }: Sample): string {
  if (/^export default defineConfig\(/m.test(code)) return CONFIG
  const exported = /^export (?:async )?(?:const|function) (\w+)/gm
  const names = [...code.matchAll(exported)].map((m) => m[1] ?? '')
  if (names.some((n) => /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(n)))
    return `src/routes/guide/${line}/+server.ts`
  if (names.some((n) => /^(loader|action|head|prerender)$/.test(n)))
    return `src/routes/guide/${line}/+page.tsx`
  return `src/guide/${line}${/\b(?:test|expect)\(/.test(code) ? '.test' : ''}.${lang}`
}

/** The files a sample stands for: one, or each part under a comment that names a path. */
export function piecesOf(sample: Sample): Piece[] {
  const { page, title, code } = sample
  const lines = code.split('\n')
  const starts =
    kindOf(sample) === 'code' ? lines.flatMap((l, at) => (NAMED.test(l) ? [at] : [])) : []
  const pieces: Piece[] = []
  const add = (path: string, from: number, to = lines.length): void => {
    pieces.push({
      page,
      path,
      line: sample.line + from,
      code: lines.slice(from, to).join('\n'),
      mark: sample.mark,
    })
  }
  if (starts[0] !== 0 || PATH.test(title)) {
    if (PATH.test(title)) add(title, 0, starts[0] || undefined)
    else if (kindOf(sample) === 'code') add(placeOf(sample), 0, starts[0])
  }
  starts.forEach((from, i) => {
    if (from > 0 || !PATH.test(title))
      add(NAMED.exec(lines[from] ?? '')?.[1] ?? '', from, starts[i + 1])
  })
  return pieces
}

/** A piece as written to disk: `before` lines of the file come before the sample's own. */
interface File {
  piece: Piece
  text: string
  before: number
}

/** One app of a page. */
export interface App {
  page: string
  dir: string
  files: Map<string, File>
  /** The page's output samples: a message a page shows is expected. */
  shown: string
  /** What `fyrqo sync` and `fyrqo build` stopped at or warned about. */
  said: string[]
  /** What the compiler to Rust refused, on a page that promises both runtimes. */
  refused: Fault[]
}

/** An error at a line of a file of an app. */
interface Fault {
  path: string
  line: number
  reason: string
}

/** Whether a page promises that its samples work on both runtimes: its description says so, or it shows Rust. */
export const promisesRust = (text: string, samples: Sample[]): boolean =>
  /^description: .*\b(?:both runtimes|Rust)\b/m.test(text) ||
  samples.some((sample) => kindOf(sample) === 'rust')

const CONFIG = 'fyrqo.config.ts'

/** The apps of a page: as many as the versions of the path it shows most often. */
export function appsOf(page: string, samples: Sample[], base: string): App[] {
  const dirs = readerDirs(page)
  const names: Names = { page: new Map(), reader: readerNames(dirs) }
  const versions = new Map<string, (File | undefined)[]>()
  // A config the reader has for this page only is one more version.
  if (dirs.slice(1).some((dir) => existsSync(join(dir, 'config.ts'))))
    versions.set(CONFIG, [undefined])
  for (const sample of samples) {
    for (const piece of piecesOf(sample)) {
      // What a build or a sync writes is shown by some pages, never put there.
      if (/^(?:dist|\.fyrqo)\//.test(piece.path)) continue
      const file =
        kindOf(sample) === 'code'
          ? { piece, ...withImports(piece, names) }
          : { piece, text: `${piece.code}\n`, before: 0 }
      versions.set(piece.path, [...(versions.get(piece.path) ?? []), file])
    }
  }
  const shown = samples
    .filter((s) => kindOf(s) === 'output')
    .map((s) => s.code)
    .join('\n')
  const most = Math.max(0, ...[...versions.values()].map((v) => v.length))
  return Array.from({ length: most }, (_, k) => {
    const files = new Map<string, File>()
    for (const [path, list] of versions) {
      const file = list[Math.min(k, list.length - 1)]
      if (file) files.set(path, file)
    }
    const dir = join(base, `${page.replace(/\.md$/, '')}-${k + 1}`)
    return { page, dir, files, shown, said: [], refused: [] }
  })
}

/** The app's compiler options over the page's files; what they import is checked with them. */
const PROJECT = 'tsconfig.guide.json'

/** The packages of the samples that this repository installs, and where. */
const INSTALLED = [
  ['', '@types/bun'],
  ['', '@cloudflare/workers-types'],
  ['packages/fyrqo', '@happy-dom/global-registrator'],
] as const

/** Whether TypeScript of the app calls its crate: a build then compiles Rust. */
const usesRust = ({ files }: App): boolean =>
  [...files.values()].some(({ text }) => text.includes("from 'rust:"))

/** The reader's app: the modules for every page, and those that only this page's samples need. */
const readerDirs = (page: string): string[] =>
  [join(READER, 'app'), join(READER, 'pages', page.replace(/\.md$/, ''))].filter((dir) =>
    existsSync(dir),
  )

/** Writes an app: the starter without its config and page, the reader's modules, the samples over them. */
function write(app: App): void {
  const { dir, files } = app
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  for (const part of ['src', 'public', 'tsconfig.json'])
    cpSync(join(STARTER, part), join(dir, part), { recursive: true })
  for (const from of readerDirs(app.page))
    cpSync(from, dir, {
      recursive: true,
      filter: (path) => usesRust(app) || path !== join(from, 'server'),
    })
  // Under their real names, tools would take the reader's app in this repository for one of its own.
  renameSync(join(dir, '.env.example'), join(dir, '.env'))
  // Rust that uses this crate is a Worker's: `fyrqo sync` writes its bindings for a page's `worker.config.ts`.
  const worker = [...files.values()].some(({ text }) => text.includes('fyrqo_worker'))
  for (const [name, wanted] of [
    ['config.ts', true],
    ['worker.config.ts', worker],
  ] as const) {
    if (!existsSync(join(dir, name))) continue
    if (wanted) renameSync(join(dir, name), join(dir, CONFIG))
    else rmSync(join(dir, name))
  }
  // Stand-ins for the npm packages the samples import and this repository does not install.
  const packages = join(dir, 'packages')
  if (existsSync(packages)) cpSync(packages, join(dir, 'node_modules'), { recursive: true })
  const link = (name: string, to: string): void => {
    mkdirSync(dirname(join(dir, 'node_modules', name)), { recursive: true })
    symlinkSync(to, join(dir, 'node_modules', name), 'dir')
  }
  link('fyrqo', join(ROOT, 'packages', 'fyrqo'))
  for (const [from, name] of INSTALLED)
    link(name, realpathSync(join(ROOT, from, 'node_modules', name)))
  writeFileSync(
    join(dir, PROJECT),
    JSON.stringify({
      extends: './tsconfig.json',
      // The built server, which an own `server.ts` imports, is JavaScript.
      compilerOptions: { allowJs: true },
      files: [...files.keys()].filter((path) => /\.tsx?$/.test(path)),
      include: ['.fyrqo/types', 'src/*.d.ts'],
    }),
  )
  for (const [path, file] of files)
    if (usesRust(app) || !path.startsWith('server/')) put(app, path, file)
}

function put({ dir }: App, path: string, { text }: File): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

/**
 * Compiles an app to Rust, into its work folder. Each file the compiler refuses is noted and left out, so that it gets
 * to the others.
 */
export async function translate(app: App): Promise<void> {
  const { dir, files, refused } = app
  if ([...files.keys()].some((path) => path.startsWith('server/')))
    for (const from of readerDirs(app.page).map((part) => join(part, 'server')))
      if (existsSync(from)) cpSync(from, join(dir, 'server'), { recursive: true })
  for (const [path, file] of files) if (path.startsWith('server/')) put(app, path, file)
  for (let done = false; !done; ) {
    try {
      const config = await loadConfig(dir)
      // A page shows a plugin before its Rust half, without which the build of an app stops.
      const plugins = config.plugins.map((p) => ({ ...p, rust: p.rust ?? false }))
      // As for a Rust server, where a call of an npm package stays JavaScript. Nothing without one may.
      const backend = { ...config.backend, runtime: 'rust' as const }
      const stays: string[] = []
      await writeRustCrate({ ...config, plugins, backend }, (line) => {
        if (/^rust: {3}/.test(line) && !/` comes from "/.test(line)) stays.push(line)
      })
      for (const line of stays) {
        const [, path = '', at, whole] = /^rust: {3}(\S+):(\d+) ([A-Z]+: )?/.exec(line) ?? []
        // A method that stays as a whole, in a file that hands its requests to a package.
        if (whole && / from '@?(?!fyrqo)[\w-]+(?:\/[\w-]+)?'/.test(files.get(path)?.text ?? ''))
          continue
        refused.push({ path, line: Number(at ?? 0), reason: `stays JavaScript: ${line}` })
      }
      done = true
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      const fault = faultOf(app, message.replaceAll(`${dir}/`, ''))
      refused.push(fault)
      if (/\.tsx?$/.test(fault.path) && fault.path !== CONFIG) rmSync(join(dir, fault.path))
      else done = true
    }
  }
  for (const { path } of refused) {
    const file = files.get(path)
    if (file) put(app, path, file)
  }
}

/** Runs a `fyrqo` command in this process. Its warnings and its error are the app's. */
async function fyrqo(app: App, command: string, ...flags: string[]): Promise<void> {
  const { log, warn, error } = console
  const { fetch } = globalThis
  // What a config names of another host (`clients`) is a file of the reader's app here.
  const files = async (input: RequestInfo | URL): Promise<Response> => {
    const { host } = new URL(input instanceof Request ? input.url : input)
    return new Response(await Bun.file(join(app.dir, 'contracts', `${host}.json`)).bytes())
  }
  globalThis.fetch = Object.assign(files, { preconnect: fetch.preconnect })
  console.log = () => {}
  console.warn = (...words: unknown[]) => void app.said.push(words.join(' ').trim())
  console.error = (...words: unknown[]) =>
    void app.said.push(words.join(' ').split('\n    at ')[0] ?? '')
  try {
    await run([command, '--root', app.dir, ...flags])
  } catch (e) {
    app.said.push(`fyrqo ${command}: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    Object.assign(console, { log, warn, error })
    globalThis.fetch = fetch
  }
}

/** The type errors of an app, from the TypeScript the reader installs. */
async function typeErrors(app: App): Promise<Fault[]> {
  const tsc = join(ROOT, 'node_modules', '.bin', 'tsc')
  const proc = Bun.spawn([tsc, '-p', PROJECT, '--pretty', 'false'], {
    cwd: app.dir,
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const out = await new Response(proc.stdout).text()
  await proc.exited
  const faults: Fault[] = []
  for (const text of out.split('\n')) {
    const [, path, line, error] = /^(.+?)\((\d+),\d+\): error (TS\d+: .*)$/.exec(text) ?? []
    if (path && error) faults.push({ path, line: Number(line), reason: error })
    else if (text.startsWith('error')) faults.push({ path: PROJECT, line: 0, reason: text })
  }
  return faults
}

/** Runs the tests among an app's samples, with nothing to reach but this machine. */
async function testFailures(app: App): Promise<Fault[]> {
  const faults: Fault[] = []
  for (const [path, { text }] of app.files) {
    // One that starts the Rust server compiles it first.
    if (!/\.test\.tsx?$/.test(path) || text.includes("'rust'")) continue
    const proc = Bun.spawn(
      [process.execPath, 'test', `./${path}`, '--preload', join(import.meta.dir, 'stay-local.ts')],
      { cwd: app.dir, stdout: 'ignore', stderr: 'pipe' },
    )
    const out = await new Response(proc.stderr).text()
    if ((await proc.exited) === 0) continue
    const reason = /^(?:error: .*|.*Error: .*)$/m.exec(out)?.[0] ?? out.trim()
    const line = Number(new RegExp(`${RegExp.escape(path)}:(\\d+)`).exec(out)?.[1] ?? 0)
    faults.push({ path, line, reason: `bun test: ${reason}` })
  }
  return faults
}

/** Runs `work` for each item, as many at a time as the machine has cores. */
async function inParallel<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: Promise<R>[] = []
  const running = new Set<Promise<R>>()
  for (const item of items) {
    const job = work(item).finally(() => running.delete(job))
    results.push(job)
    running.add(job)
    if (running.size >= availableParallelism()) await Promise.race(running)
  }
  return Promise.all(results)
}

/** How a message names the route of a file: `/blog/hello` or `route blog/[slug]`, for `src/routes/blog/[slug]/+page.tsx`. */
function routePattern(path: string): RegExp | undefined {
  const [, route] = /^src\/routes((?:\/.+)?)\/\+(?:page|server)\.tsx?$/.exec(path) ?? []
  if (route === undefined) return undefined
  const segments = route.split('/').filter((s) => s && !s.startsWith('('))
  const pattern = segments.map((s) => (s.startsWith('[') ? '[^/\\s]+' : RegExp.escape(s)))
  return new RegExp(`(?:(?<=\\s)/|(?<=\\broute ))${pattern.join('/')}(?=[\\s:,]|$)`)
}

/** The file that a message of `fyrqo` names first (`src/hooks.ts:4:1: …`), when it is a sample's, and its line. */
function faultOf(app: App, message: string): Fault {
  for (const [path] of app.files)
    if (routePattern(path)?.test(message)) return { path, line: 0, reason: message }
  const [first] = [...app.files.keys()]
    .map((path) => ({ path, at: message.indexOf(path) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
  if (!first) return { path: '', line: 0, reason: message }
  const { path, at } = first
  const line = /^:(\d+)/.exec(message.slice(at + path.length))?.[1]
  return { path, line: Number(line ?? 0), reason: message }
}

/**
 * The problems of a page's apps. A sample that is in several of them holds when one app has no fault in it; otherwise
 * the faults of the app with the fewest are reported.
 */
function problemsOf(apps: { app: App; faults: Fault[] }[]): Problem[] {
  const best = new Map<Piece, { problems: Problem[]; excused: number }>()
  const others = new Map<string, Problem>()
  for (const { app, faults } of apps) {
    for (const [path, { piece, before }] of app.files) {
      const { page, line: first, mark } = piece
      const at = (line: number): number => Math.max(first, first + line - before - 1)
      const inFile = (list: Fault[]): Problem[] =>
        list.flatMap(({ path: p, line, reason }) =>
          p === path ? [{ page, line: at(line), reason }] : [],
        )
      const [own, native] = [inFile(faults), inFile(app.refused)]
      const problems = [...(mark === 'not checked' ? [] : own), ...(mark ? [] : native)]
      const excused = (mark === 'not checked' ? own.length : 0) + (mark ? native.length : 0)
      const known = best.get(piece)
      if (!known || problems.length + excused < known.problems.length + known.excused)
        best.set(piece, { problems, excused })
    }
    // Not in a sample: the config's problem, or a file of the reader's app that a sample does not fit.
    const first = Math.min(...[...app.files.values()].map((f) => f.piece.line))
    for (const { path, line, reason } of [...faults, ...app.refused])
      if (!app.files.has(path))
        others.set(reason, {
          page: app.page,
          line: app.files.get(CONFIG)?.piece.line ?? first,
          reason: path ? `${path}:${line}: ${reason}` : reason,
        })
  }
  const own = [...best].flatMap(([{ mark, page, line }, { problems, excused }]) =>
    mark && !excused
      ? [...problems, { page, line, reason: `this sample holds: remove the comment "${mark}"` }]
      : problems,
  )
  return [...own, ...others.values()]
}

/** Writes an app and builds it for the TypeScript runtime. */
export async function build(app: App): Promise<void> {
  write(app)
  await fyrqo(app, 'sync')
  if (!usesRust(app)) await fyrqo(app, 'build', '--runtime=ts')
}

/** Builds and type-checks the apps of the pages. Those of the `native` pages are compiled to Rust too. */
async function checkApps(apps: App[], native: Set<string>): Promise<Problem[]> {
  for (const app of apps) {
    await build(app)
    if (!native.has(app.page)) continue
    await translate(app)
    // The tests among the samples would compile a crate that is there.
    if (!usesRust(app)) rmSync(join(app.dir, 'server'), { recursive: true, force: true })
  }
  const checked = await inParallel(apps, async (app) => ({
    app,
    faults: [
      ...app.said
        .filter((message) => !app.shown.includes(message))
        .map((message) => faultOf(app, message.replaceAll(`${app.dir}/`, ''))),
      ...([...app.files.keys()].some((path) => /\.tsx?$/.test(path)) ? await typeErrors(app) : []),
      ...(await testFailures(app)),
    ],
  }))
  const pages = new Set(apps.map(({ page }) => page))
  return [...pages].flatMap((page) => problemsOf(checked.filter(({ app }) => app.page === page)))
}

/** What a look at the sample alone tells. `line` is the sample's. */
function textProblems(sample: Sample): { line: number; reason: string }[] {
  const kind = kindOf(sample)
  if (!kind) return [{ line: 0, reason: `a fence of "${sample.lang}", which nothing checks` }]
  if (sample.mark === 'not checked') return []
  if (kind === 'command') return commandProblems(sample)
  const page = /\+(?:page|layout)\.tsx$/.test(sample.title)
  const reason =
    kind === 'data'
      ? dataProblem(sample)
      : page && !hasDefault(sample.code)
        ? 'a page or a layout without a component: fyrqo build names it'
        : undefined
  return reason ? [{ line: 0, reason }] : []
}

/** Checks the pages (file name → text) and returns what is wrong, in the order of the pages and their lines. */
export async function check(pages: Map<string, string>, base: string): Promise<Problem[]> {
  const problems: Problem[] = []
  const apps: App[] = []
  const native = new Set<string>()
  for (const [page, text] of pages) {
    const samples = samplesOf(page, text)
    if (promisesRust(text, samples)) native.add(page)
    for (const { line, reason } of nameProblems(text)) problems.push({ page, line, reason })
    for (const sample of samples)
      for (const { line, reason } of textProblems(sample))
        problems.push({ page, line: sample.line + line, reason })
    apps.push(...appsOf(page, samples, base))
  }
  problems.push(...(await checkApps(apps, native)))
  const order = [...pages.keys()]
  return problems.sort((a, b) => order.indexOf(a.page) - order.indexOf(b.page) || a.line - b.line)
}

/** The pages of the guide, all or the named ones (`jobs` or `jobs.md`). */
export function guidePages(names: string[] = []): Map<string, string> {
  const wanted = names.map((n) => (n.endsWith('.md') ? n : `${n}.md`))
  const files = readdirSync(GUIDE)
    .filter((f) => f.endsWith('.md'))
    .sort()
  const missing = wanted.filter((n) => !files.includes(n))
  if (missing.length) throw new Error(`docs/guide has no ${missing.join(', ')}`)
  return new Map(
    files
      .filter((f) => !wanted.length || wanted.includes(f))
      .map((f) => [f, readFileSync(join(GUIDE, f), 'utf8')]),
  )
}

/** The command: checks the pages its arguments name, prints what is wrong, and fails when something is. */
export async function report(run: typeof check): Promise<void> {
  const args = process.argv.slice(2)
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-guide-')))
  const started = performance.now()
  // What the samples import is typed by this checkout's sources.
  buildDeclarations()
  const problems = await run(guidePages(args.filter((a) => !a.startsWith('-'))), base)
  for (const { page, line, reason } of problems)
    console.log(`docs/guide/${page}:${line}: ${reason.replace(/\s*\n\s*/g, ' / ')}`)
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  console.log(`${problems.length} problem${problems.length === 1 ? '' : 's'} in ${seconds} s`)
  if (args.includes('--keep')) console.log(`apps: ${relative(process.cwd(), base)}`)
  else rmSync(base, { recursive: true, force: true })
  if (problems.length) process.exitCode = 1
}

if (import.meta.main) await report(check)
