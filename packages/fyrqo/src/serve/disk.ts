/**
 * How a file is opened and read: at once, which costs least, or off the event loop, where a slow disk holds up nobody.
 * A network disk can take 20 ms for each call, and all other requests of the process would wait for it.
 */
import {
  close,
  closeSync,
  constants,
  fstat,
  fstatSync,
  open,
  openSync,
  read,
  readSync,
} from 'node:fs'
import {
  DISK_LATE_FILES,
  DISK_LATE_MS,
  DISK_LATE_PAUSE,
  DISK_LATE_WITHIN,
} from '#config/defaults-hosts'

/** Without `O_NONBLOCK` a pipe that nobody writes to would hold up the server. Windows has neither. */
const READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)

/** An open file: its number, its size and its date. */
export interface Opened {
  readonly fd: number
  readonly size: number
  readonly mtimeMs: number
}

const shorter = (): Error => new Error('[fyrqo] a file became shorter while it was read')
const ignored = (): void => {}

/**
 * What is known of the disk's speed. One late file says nothing: on a busy machine the process loses its processor for
 * as long, some times a second. Several that come soon after each other are the disk's. After the pause the first late
 * one is enough.
 */
export class Disk {
  #slowUntil = 0
  /** Late files with few others between them, and those in time since the last one. */
  #late = 0
  #inTime = 0

  constructor(readonly now: () => number) {}

  /** Whether a file is read at once, `at` this time. */
  fast(at: number): boolean {
    return at >= this.#slowUntil
  }

  /** A file was read at once, and held up everybody for `ms`. Gives whether the disk is still a fast one. */
  took(ms: number): boolean {
    if (ms <= DISK_LATE_MS) {
      if (++this.#inTime >= DISK_LATE_WITHIN) this.#late = 0
      return true
    }
    this.#inTime = 0
    if (++this.#late < DISK_LATE_FILES) return true
    this.#late = DISK_LATE_FILES - 1
    this.#slowUntil = this.now() + DISK_LATE_PAUSE
    return false
  }
}

/** Opens a regular file at once, or gives `null`. */
export function openNow(path: string): Opened | null {
  let fd: number | undefined
  try {
    fd = openSync(path, READ)
    const info = fstatSync(fd)
    if (info.isFile()) return { fd, size: info.size, mtimeMs: info.mtimeMs }
  } catch {
    // Not there, or not for us to read.
  }
  if (fd !== undefined) closeSync(fd)
  return null
}

/** The same off the event loop. */
export const openLater = (path: string): Promise<Opened | null> =>
  new Promise((resolve) => {
    open(path, READ, (failed, fd) => {
      if (failed) return resolve(null)
      fstat(fd, (error, info) => {
        if (!error && info.isFile()) return resolve({ fd, size: info.size, mtimeMs: info.mtimeMs })
        closeLater(fd)
        resolve(null)
      })
    })
  })

/** `length` bytes from `start`, at once. */
export function readNow(fd: number, start: number, length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length)
  let at = 0
  while (at < length) {
    const count = readSync(fd, bytes, at, length - at, start + at)
    if (!count) throw shorter()
    at += count
  }
  return bytes
}

/** The same off the event loop. */
export function readLater(
  fd: number,
  start: number,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(length)
  return new Promise((resolve, reject) => {
    const readOn = (at: number): void => {
      if (at >= length) resolve(bytes)
      else
        read(fd, bytes, at, length - at, start + at, (error, count) => {
          if (error || !count) reject(error ?? shorter())
          else readOn(at + count)
        })
    }
    readOn(0)
  })
}

export const closeLater = (fd: number): void => close(fd, ignored)
