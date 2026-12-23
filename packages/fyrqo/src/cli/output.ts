/**
 * Where `fyrqo build` writes: a folder beside the app's output, which takes its place when the whole build has
 * succeeded. Until then the last good build stays as it is, also when this one fails or is stopped.
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { physicalPath } from '#adapters/utils/paths'
import { SERVICE_FILE } from '#config/defaults-services'
import type { ResolvedConfig } from './config.ts'
import { checkNoData, checkOutDir } from './out-dir.ts'
import { isRunning } from './sessions.ts'
import { onEachSignal } from './signals.ts'

/** The output of one build while it is made. */
export interface Output {
  /** Where the build writes. */
  dir: string
  /** A path in `dir`, or a text that names some, as it is once the build is in its place. */
  final: (text: string) => string
  /** Puts the build in its place. */
  finish: () => void
  /** Throws the build away. Returns the error to end with, which says what is in the output folder now. */
  discard: (error: unknown) => Error
}

/** This machine or container, as the folders of its builds name it: process numbers count on one alone. */
const HOST = Bun.hash(hostname()).toString(36).slice(0, 6)
/** A folder of a build on another machine that is older belongs to none that still runs. */
const DAY = 24 * 60 * 60 * 1000
/** The folders of the builds this process runs. */
const running = new Set<string>()

/** How the names of the folders start in which `outDir` is built. */
const stagePrefix = (outDir: string): string => `.${basename(outDir)}.fyrqo-`

const isMissing = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'ENOENT'

/** Removes a folder of a build. What stays is removed by the next build. */
function removeQuietly(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {}
}

/** Removes what killed builds left in `parent`: the folders whose names start with `prefix`. */
function removeLeft(parent: string, prefix: string): void {
  for (const entry of readdirSync(parent)) {
    const [, host, pid] = /^(\w+)-(\d+)-\w+$/.exec(entry.slice(prefix.length)) ?? []
    const path = join(parent, entry)
    if (!entry.startsWith(prefix) || !host || running.has(path)) continue
    // `bun --watch` starts a stopped build again under the same number: a folder of this process is a stopped one's.
    const left =
      host === HOST
        ? Number(pid) === process.pid || !isRunning(Number(pid))
        : Date.now() - (lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > DAY
    if (left) removeQuietly(path)
  }
}

/** Copies one file or link. */
function copy(from: string, to: string): void {
  if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), to)
  else copyFileSync(from, to)
}

/**
 * Puts the files of `from` into `to`, which stays the same folder: first the files it does not have yet, then the ones
 * it has under the same name, each at once, and last it loses what is no part of the new build. Returns what could not
 * be removed.
 */
function fill(from: string, to: string): string[] {
  const made = new Set<string>()
  const there: string[] = []
  const add = (at: string): void => {
    mkdirSync(join(to, at), { recursive: true })
    for (const entry of readdirSync(join(from, at), { withFileTypes: true })) {
      const path = join(at, entry.name)
      made.add(path)
      const old = lstatSync(join(to, path), { throwIfNoEntry: false })
      const same = old?.isDirectory() === entry.isDirectory()
      if (old && !same) rmSync(join(to, path), { recursive: true })
      if (entry.isDirectory()) add(path)
      else if (old && same) there.push(path)
      else copy(join(from, path), join(to, path))
    }
  }
  add('')
  for (const path of there) {
    const next = join(to, path + basename(from))
    copy(join(from, path), next)
    renameSync(next, join(to, path))
  }
  const stuck: string[] = []
  const clear = (at: string): void => {
    for (const entry of readdirSync(join(to, at), { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (made.has(path)) {
        if (entry.isDirectory()) clear(path)
        continue
      }
      try {
        rmSync(join(to, path), { recursive: true, force: true })
      } catch {
        stuck.push(join(to, path))
      }
    }
  }
  clear('')
  return stuck
}

/** Puts the build in `dir` where the folder `real` is. Returns the files of the last one that could not be removed. */
function swap(dir: string, real: string): string[] {
  const old = `${dir}old`
  try {
    renameSync(real, old)
  } catch (e) {
    // A mounted folder, one from an earlier layer of an image, one in use on Windows: it stays, with new contents.
    if (!isMissing(e)) return fill(dir, real)
  }
  const stuck: string[] = []
  try {
    renameSync(dir, real)
  } catch {
    // Another build has put its own there meanwhile, or this one is on another disk or in use.
    if (existsSync(old) && !existsSync(real)) renameSync(old, real)
    stuck.push(...fill(dir, real))
  }
  removeQuietly(old)
  // It has files of another user, such as those of a build in a container.
  if (existsSync(old)) stuck.push(old)
  return stuck
}

/** The folder a build of `config` writes to, and what becomes of it. */
export function stageOutput(config: ResolvedConfig): Output {
  const { root, outDir } = config
  // Judged by where it really is, when the build starts and again before anything in it is replaced.
  const target = (): string => {
    checkOutDir(config, outDir)
    checkNoData(config, outDir)
    return physicalPath(outDir)
  }
  const real = target()
  const prefix = stagePrefix(real)
  const make = (parent: string): string => {
    mkdirSync(parent, { recursive: true })
    removeLeft(parent, prefix)
    const id = crypto.randomUUID().slice(0, 8)
    const made = join(parent, `${prefix}${HOST}-${process.pid}-${id}`)
    mkdirSync(made)
    // For Git, and for tools that look through the project while it is built (Tailwind).
    writeFileSync(join(made, '.gitignore'), '*\n')
    return made
  }
  let dir = ''
  try {
    dir = make(dirname(real))
  } catch {
    // Who builds may own the output folder alone, not the one it is in.
    dir = make(config.workDir)
  }
  const names = [root, process.cwd()].map((from) => [relative(from, dir), relative(from, outDir)])
  const final = (text: string): string =>
    [[dir, outDir], ...names].reduce((t, [from = '', to = '']) => t.replaceAll(from, to), text)
  const drop = (): void => removeQuietly(dir)
  running.add(dir)
  process.once('exit', drop)
  const ignoreSignals = onEachSignal((signal) => process.exit(signal === 'SIGINT' ? 130 : 143))
  const end = (): void => {
    drop()
    process.off('exit', drop)
    ignoreSignals()
    running.delete(dir)
  }
  const shown = relative(root, outDir)
  let changed = false
  return {
    dir,
    final,
    finish() {
      const to = target()
      rmSync(join(dir, '.gitignore'), { force: true })
      changed = true
      const stuck = swap(dir, to)
      end()
      if (stuck.length)
        console.warn(`  [fyrqo] Left from the last build, remove it yourself: ${stuck.join(', ')}`)
    },
    discard(error) {
      end()
      const text = final(error instanceof Error ? error.message : String(error))
      const kept = existsSync(join(real, 'server'))
        ? `\n  ${shown} was not changed: it still holds the last good build.`
        : ''
      const mixed = `\n  ${shown} may hold files of two builds now. Build again.`
      return new Error(text + (changed ? mixed : kept), { cause: error })
    },
  }
}

/**
 * After a build with `services`: `outDir` holds a folder for each. What an app without services once built right into
 * it would still start, and always show that old version. It goes when every service has a build of its own.
 */
export function removeSingleBuild(app: ResolvedConfig): void {
  const { root, outDir } = app
  const services = Object.keys(app.services)
  // Another command can be building a service meanwhile, in a folder beside its output.
  const old = readdirSync(outDir)
    .filter((entry) => !services.some((s) => entry === s || entry.startsWith(stagePrefix(s))))
    .sort()
  // The two folders every build has. A service can have the name of one.
  if (!old.includes('client') && !old.includes('server')) return
  const shown = relative(root, outDir)
  const waiting = services.filter((name) => !existsSync(join(outDir, name, SERVICE_FILE)))
  if (waiting.length) {
    console.warn(
      `  [fyrqo] ${shown} still holds the app as it was built before it had services, and starting that shows the old version. It is removed once each service is built (not yet: ${waiting.join(', ')}).`,
    )
    return
  }
  checkNoData(app, outDir)
  for (const entry of old) rmSync(join(outDir, entry), { recursive: true, force: true })
  console.log(
    `  ${shown}: removed the build from before the app had services (${old.join(', ')}). Start the service instead: fyrqo start ${services[0]}\n`,
  )
}
