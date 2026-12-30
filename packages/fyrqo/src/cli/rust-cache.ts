/**
 * The folder that all Rust builds share (`rust.targetDir`) grows with each app, each version of a crate and each
 * profile, and Cargo removes nothing (RFC 0053). Each build marks what it used. When the folder is larger than
 * `rust.cacheBytes`, what no build has used for the longest time goes.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import * as d from '#config/defaults'
import { isRecord } from '#config/guards'

/** Fyrqo's own part of the folder. */
const OWN = '.fyrqo'
/** Says when the folder was looked through. */
const LOOKED = 'looked'
/** Cargo's name for the folder of one unit: `build/<package>/<this>`. */
const UNIT = /^[0-9a-f]{16}$/
/** A crate that Fyrqo makes for one app: what it was built into has this at the end of its name. */
const ONE_APP = /^fyrqo-(?:app|addon)-(.*)$/

/** Something in the folder that goes as a whole. */
interface Unit {
  readonly paths: readonly string[]
  /** When a build used it, in milliseconds. */
  readonly used: number
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

const timeOf = (path: string): number => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/** The folders of the units that a build used, by what Cargo says with `--message-format=json`. */
export function unitsOf(messages: string): string[] {
  const units = new Set<string>()
  for (const line of messages.split('\n')) {
    if (!line.startsWith('{')) continue
    const said: unknown = JSON.parse(line)
    if (!isRecord(said)) continue
    const names = Array.isArray(said.filenames) ? said.filenames : []
    for (const file of [...names, said.out_dir]) {
      if (typeof file !== 'string') continue
      const parts = file.split(sep)
      const at = parts.lastIndexOf('build')
      if (at >= 0 && UNIT.test(parts[at + 2] ?? '')) units.add(parts.slice(0, at + 3).join(sep))
    }
  }
  return [...units]
}

/** Notes that `units`, and what the crate `name` was built into in `profile`, are in use. */
export function markUsed(units: readonly string[], profile: string, name: string): void {
  const now = new Date()
  const own = join(profile, 'build', name)
  for (const dir of [...units, ...list(own).map((unit) => join(own, unit))])
    try {
      utimesSync(dir, now, now)
    } catch {
      // Another build has just made it anew.
    }
}

/** The folders with a `build` of their own: `debug`, `release`, and the same of each target. */
function profilesOf(dir: string): string[] {
  const inside = (at: string): string[] =>
    list(at).flatMap((name) => (existsSync(join(at, name, 'build')) ? [join(at, name)] : []))
  return [
    ...inside(dir),
    ...list(dir).flatMap((name) => (name.startsWith('.') ? [] : inside(join(dir, name)))),
  ]
}

/** What is in `profile`. The files of an app's crate go with it. An older Cargo has other folders, which stay. */
function unitsIn(profile: string): Unit[] {
  const files = list(profile)
  const crates = list(join(profile, 'build')).flatMap((name): Unit[] => {
    const at = join(profile, 'build', name)
    const units = list(at).filter((unit) => UNIT.test(unit))
    const app = ONE_APP.exec(name)?.[1]
    if (app === undefined)
      return units.map((unit) => ({ paths: [join(at, unit)], used: timeOf(join(at, unit)) }))
    if (!units.length) return []
    const made = files.filter((file) => file.replace(/\.\w+$/, '').endsWith(app))
    const used = Math.max(...units.map((unit) => timeOf(join(at, unit))))
    return [{ paths: [at, ...made.map((file) => join(profile, file))], used }]
  })
  const steps = join(profile, 'incremental')
  return [
    ...crates,
    ...list(steps).map((name) => ({ paths: [join(steps, name)], used: timeOf(join(steps, name)) })),
  ]
}

/** What `path` takes on the disk. A file with two names counts once. */
function bytesOf(path: string, seen: Set<number>): number {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(path)
  } catch {
    return 0
  }
  if (stat.isDirectory())
    return list(path).reduce((sum, name) => sum + bytesOf(join(path, name), seen), 0)
  if (stat.nlink > 1) {
    if (seen.has(stat.ino)) return 0
    seen.add(stat.ino)
  }
  return stat.size
}

/** Whether the process of the note `file` still runs. One of another container is not seen here: then its age says it. */
function isOpen(file: string): boolean {
  const pid = Number(basename(file).split('-')[1])
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return Date.now() - timeOf(file) < d.RUST_CACHE_REST
  }
}

/** The notes of the others that build, or that clean. */
function others(dir: string, kind: 'build' | 'clean'): string[] {
  const found: string[] = []
  for (const name of list(join(dir, OWN))) {
    if (!name.startsWith(`${kind}-`)) continue
    const file = join(dir, OWN, name)
    if (isOpen(file)) found.push(file)
    else rmSync(file, { force: true })
  }
  return found
}

let notes = 0
/** Puts a note into the folder; the result takes it away. */
function note(dir: string, kind: 'build' | 'clean'): () => void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    // Backups leave such a folder out. Cargo writes it only into one that it makes itself.
    writeFileSync(join(dir, 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n')
  }
  mkdirSync(join(dir, OWN), { recursive: true })
  const file = join(dir, OWN, `${kind}-${process.pid}-${notes++}`)
  writeFileSync(file, '')
  return () => rmSync(file, { force: true })
}

/** Runs `build` while nobody cleans the folder. Each says that it begins before it looks for the other. */
export async function whileBuilding<T>(dir: string, build: () => Promise<T>): Promise<T> {
  const done = note(dir, 'build')
  try {
    while (others(dir, 'clean').length) await Bun.sleep(20)
    return await build()
  } finally {
    done()
  }
}

/**
 * Removes what was not used for the longest time until the folder is not larger than `most` bytes, and gives the bytes
 * that are free now. What a build has used lately stays, however large it is. Nothing while another build runs, or when it
 * was looked through a short time ago.
 */
export async function cleanCache(dir: string, most: number, now = Date.now()): Promise<number> {
  const looked = join(dir, OWN, LOOKED)
  if (!most || now - timeOf(looked) < d.RUST_CACHE_REST) return 0
  const done = note(dir, 'clean')
  const old = join(dir, OWN, `old-${process.pid}-${notes++}`)
  let freed = 0
  try {
    if (others(dir, 'build').length) return 0
    writeFileSync(looked, '')
    const seen = new Set<number>()
    const units = profilesOf(dir)
      .flatMap(unitsIn)
      .sort((a, b) => b.used - a.used)
      .map((unit) => ({
        ...unit,
        bytes: unit.paths.reduce((sum, path) => sum + bytesOf(path, seen), 0),
      }))
    let kept = 0
    for (const { paths, used, bytes } of units) {
      kept += bytes
      if (kept <= most || now - used < d.RUST_CACHE_REST) continue
      freed += bytes
      // Renamed they are gone at once. To delete them takes longer, and no build has to wait for that.
      mkdirSync(old, { recursive: true })
      for (const path of paths) moveAway(path, join(old, `${notes++}`))
    }
  } finally {
    done()
  }
  // Also what a process that was ended left behind.
  const gone = list(join(dir, OWN)).filter((name) => name.startsWith('old-'))
  await Promise.all(
    gone.map((name) => rm(join(dir, OWN, name), { recursive: true, force: true }).catch(() => {})),
  )
  return freed
}

function moveAway(path: string, to: string): void {
  try {
    renameSync(path, to)
    // The folder of a package without a unit says nothing.
    const parent = dirname(path)
    if (basename(dirname(parent)) === 'build' && !list(parent).length)
      rmSync(parent, { recursive: true, force: true })
  } catch {
    // Something holds it, as a program that runs on Windows: next time.
  }
}
