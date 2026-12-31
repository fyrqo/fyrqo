/**
 * What the other apps of a project see of one app's API (RFC 0055): declarations that TypeScript writes with that
 * app's own options and global types. The callers name them as a project reference, so an editor still reads the source
 * and shows a change at once, while `tsc` takes the declarations and never checks the app's files a second time.
 *
 * A declaration that means nothing outside its app (it names a global type, or a package only that app has) would be
 * `any` there without a word. Such an endpoint is left out: its callers read its source, as they do without references.
 */
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, parse, relative, resolve } from 'node:path'
import { TSCONFIG } from '#config/defaults'
import { CLIENT_TSCONFIG, DECLARATIONS_DIR } from '#config/defaults-services'
import { within, writeIfChanged } from '#config/fs'
import { record } from '#config/guards'

/** An app whose endpoints others call. */
export interface Callee {
  root: string
  /** Its work folder, with its generated `types`. */
  workDir: string
  /** The modules of its endpoints. */
  endpoints: readonly string[]
  /** What its program has beside them, from `workDir`, where it has no tsconfig of its own. */
  include: readonly string[]
  /** The tsconfig its editor uses: its own, or the project's. */
  tsconfig: string
  /** Files of every app that the declarations may name (`services.d.ts`). */
  shared: readonly string[]
  /** Whether a file is this app's own, not shared code. */
  owns: (file: string) => boolean
}

/** An endpoint whose callers read its source, and why. */
export interface LeftOut {
  file: string
  why: string
}

const SOURCE = /(?<!\.d)\.([cm]?)tsx?$/
const DIAGNOSTIC = /^(.+?)\(\d+,\d+\): error (TS\d+: .*)$/
const RELATIVE = /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.[^"']*)\1/g

/** The compiler of the app, which its editor and its CI use too; `undefined` without one. */
export function appCompiler(root: string): { bin: string; version: string } | undefined {
  try {
    const file = createRequire(join(root, 'package.json')).resolve('typescript/package.json')
    const about = record(JSON.parse(readFileSync(file, 'utf8')))
    return { bin: join(dirname(file), 'bin', 'tsc'), version: String(about?.version) }
  } catch {
    return undefined
  }
}

/** The tsconfig that an editor takes for the files in `dir`: the nearest one, up to the project's. */
export function nearestTsconfig(dir: string, root: string): string | undefined {
  for (let at = dir; within(root, at); at = dirname(at)) {
    const file = join(at, TSCONFIG)
    if (existsSync(file)) return file
  }
  return undefined
}

/** What a run of the compiler found, by file, and the files it read. */
interface Compiled {
  found: ReadonlyMap<string, string>
  files: string[]
}
const NOTHING: Compiled = { found: new Map(), files: [] }

/** Runs the compiler on a project. */
async function compile(bin: string, cwd: string, project: string): Promise<Compiled> {
  // Into a file: TypeScript 5 and 6 end without waiting for a pipe, which then has the beginning only.
  const said = `${project}.txt`
  const child = Bun.spawn(
    [process.execPath, bin, '-p', project, '--pretty', 'false', '--listFiles'],
    { cwd, stdin: 'ignore', stdout: Bun.file(said), stderr: 'ignore' },
  )
  await child.exited
  const text = readFileSync(said, 'utf8')
  rmSync(said)
  const found = new Map<string, string>()
  const files: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const [, file, message] = DIAGNOSTIC.exec(line) ?? []
    if (file && message) {
      const path = resolve(cwd, file)
      if (!found.has(path)) found.set(path, message)
    } else if (line && !line.startsWith(' ') && existsSync(line)) files.push(resolve(line))
  }
  return { found, files }
}

/** Where the declaration of `file` goes in `dir`: by its whole path, so that none can end up outside of the folder. */
const declarationOf = (dir: string, file: string): string =>
  join(dir, relative(parse(file).root, file)).replace(SOURCE, '.d.$1ts')

/** `file` and the declarations it reaches in its folder, also those of the app that TypeScript did not write. */
function reached(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file) || !existsSync(file)) return seen.add(file)
  seen.add(file)
  for (const [, , path = ''] of readFileSync(file, 'utf8').matchAll(RELATIVE)) {
    const to = resolve(dirname(file), path)
    const named = [
      to.replace(SOURCE, '.d.$1ts').replace(/(?<!\.d)\.([cm]?)jsx?$/, '.d.$1ts'),
      `${to}.d.ts`,
      join(to, 'index.d.ts'),
    ].find((candidate) => candidate !== to && existsSync(candidate))
    if (named) reached(named, seen)
    else if (SOURCE.test(to)) seen.add(to.replace(SOURCE, '.d.$1ts'))
  }
  return seen
}

/** The state of the files that the last run read; a change of any calls for another. */
function stamp(files: readonly string[], more: readonly unknown[]): string {
  const hash = createHash('sha256').update(JSON.stringify(more))
  for (const file of files) {
    const stat = statSync(file, { throwIfNoEntry: false })
    hash.update(`\0${file}\0${stat?.mtimeMs}\0${stat?.size}`)
  }
  return hash.digest('hex')
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

/**
 * Writes the declarations of `app` and the project that its callers refer to (`tsconfig.client.json` in its work
 * folder). Does nothing when no file of the app's program has changed since. With `retry`, it looks again at the
 * endpoints that were left out: a file or a package that was missing may be there now.
 */
export async function writeDeclarations(
  app: Callee,
  tsc: { bin: string; version: string },
  retry: boolean,
): Promise<LeftOut[]> {
  const { root, workDir } = app
  const project = join(workDir, CLIENT_TSCONFIG)
  const out = join(workDir, DECLARATIONS_DIR)
  const state = join(workDir, `${DECLARATIONS_DIR}.json`)
  const rel = (file: string) => relative(workDir, file).replaceAll('\\', '/')
  const endpoints = app.endpoints.filter((file) => SOURCE.test(file))
  const types = join(workDir, 'types')
  const generated = existsSync(types)
    ? readdirSync(types, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.d.ts'))
        .map((file) => join(types, file))
        .sort()
    : []
  const own = app.tsconfig !== join(root, TSCONFIG)
  // One without a list means the files beside it, which TypeScript would look for beside ours.
  const lists = own && /"(?:include|files)"\s*:/.test(readFileSync(app.tsconfig, 'utf8'))
  const include = own ? [`${rel(dirname(app.tsconfig))}/**/*`] : app.include
  const config = (dir: string, files: readonly string[], include?: readonly string[]) => ({
    extends: rel(app.tsconfig),
    compilerOptions: {
      composite: true,
      incremental: true,
      noEmit: false,
      noEmitOnError: false,
      declaration: true,
      declarationMap: false,
      emitDeclarationOnly: true,
      rootDir: rel(parse(root).root),
      outDir: rel(dir),
      declarationDir: rel(dir),
      tsBuildInfoFile: rel(`${dir}.tsbuildinfo`),
    },
    files: files.map(rel),
    ...(include ? { include, exclude: ['**/node_modules'] } : {}),
  })
  const key = [tsc.version, app.tsconfig, endpoints, generated, include, lists]
  const last = readState(state)
  if (last && existsSync(project) && existsSync(out) && last.stamp === stamp(last.files, key))
    if (!retry || last.left.length === 0) return last.left

  const next = `${out}.next`
  const emit = join(workDir, `${DECLARATIONS_DIR}.tsconfig.json`)
  const check = join(workDir, `${DECLARATIONS_DIR}.check.json`)
  rmSync(next, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })
  const beside = [...generated, ...app.shared.filter((file) => existsSync(file))]
  writeFileSync(emit, json(config(next, [...endpoints, ...beside], lists ? undefined : include)))
  const left: LeftOut[] = []
  // The compiler names no tsconfig among the files it read.
  const read = [join(root, TSCONFIG), app.tsconfig]
  const listed = new Set<string>()
  try {
    const emitted = endpoints.length ? await compile(tsc.bin, root, emit) : NOTHING
    read.push(...emitted.files)
    const made = endpoints.map((file) => declarationOf(next, file)).filter((f) => existsSync(f))
    // What a caller reads, alone: a name it does not find here is one that only the app itself knows.
    writeFileSync(
      check,
      json({
        extends: rel(join(root, TSCONFIG)),
        compilerOptions: {
          noEmit: true,
          composite: false,
          incremental: false,
          skipLibCheck: false,
        },
        files: [...made, ...app.shared.filter((file) => existsSync(file))].map(rel),
        include: [],
      }),
    )
    const unknown = made.length ? (await compile(tsc.bin, root, check)).found : NOTHING.found
    const sources = new Map(emitted.files.map((file) => [declarationOf(next, file), file]))
    for (const file of endpoints) {
      const all = reached(declarationOf(next, file))
      // One that is missing first: the files that name it have an error only for that.
      const fault = [...all].find((d) => !existsSync(d)) ?? [...all].find((d) => unknown.has(d))
      if (fault === undefined)
        for (const d of all) {
          const source = sources.get(d)
          if (source && SOURCE.test(source) && app.owns(source)) listed.add(source)
        }
      else {
        const source = sources.get(fault) ?? file
        left.push({
          file: source,
          why: unknown.get(fault) ?? emitted.found.get(source) ?? 'TypeScript wrote no declaration',
        })
      }
    }
    rmSync(out, { recursive: true, force: true })
    mkdirSync(next, { recursive: true })
    renameSync(next, out)
  } finally {
    for (const file of [next, `${next}.tsbuildinfo`, emit, check])
      rmSync(file, { recursive: true, force: true })
  }
  writeIfChanged(project, json(config(out, [...listed].sort(), ['types/**/*.d.ts'])))
  const one = [...new Map(left.map((l) => [l.file, l])).values()]
  writeFileSync(state, json({ stamp: stamp(read, key), files: read, left: one }))
  return one
}

/** What the last run noted. */
interface State {
  stamp: string
  files: string[]
  left: LeftOut[]
}
function readState(file: string): State | undefined {
  if (!existsSync(file)) return undefined
  try {
    const state: State = JSON.parse(readFileSync(file, 'utf8'))
    return state
  } catch {
    // Cut off: written again.
    return undefined
  }
}
