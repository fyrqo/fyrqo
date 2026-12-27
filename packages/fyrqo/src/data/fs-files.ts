/**
 * `ctx.files` in a folder, on Bun, Node and Deno. A file there is always whole: it is written to a temporary file,
 * which then takes its place by a rename. Readers get the old file or the new one, and a write that fails (a full
 * disk) changes nothing. The Rust server keeps its files in the same way (`file_store.rs`).
 */

import { DATA_FILES_DIR, DATA_FILES_TEMP_AGE } from '#config/defaults'
import { enter, leave } from './turns.ts'
import type { FileStore } from './types.ts'
import { readers } from './values.ts'

/** Folder of `fsFiles` that keeps content types next to the files. */
export const META = '.fyrqo-meta'

/**
 * A key of `ctx.files`, the same in every store (`safe_key` in Rust): a relative path without `..`, backslashes or NUL,
 * outside `META`.
 */
export function safeKey(key: string): string {
  const parts = key.split('/')
  if (
    !key ||
    key.startsWith('/') ||
    /[\\\0]/.test(key) ||
    parts.some((p) => p === '' || p === '.' || p === '..' || p === META)
  )
    throw new Error(`ctx.files: invalid key ${JSON.stringify(key)}`)
  return key
}

/** Where the store keeps content types (`<key>.json`) and the files that are being written (`tmp/<id>`). */

/** The name of a temporary file (a UUID), and of one beside its place on another disk. */
const TEMP = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/
const BESIDE = /(?:^|\/)\.fyrqo-meta-[\da-f-]{36}$/

interface Fs {
  readFile(path: string): Promise<Uint8Array<ArrayBuffer>>
  readFile(path: string, encoding: 'utf8'): Promise<string>
  writeFile(path: string, data: Uint8Array | string): Promise<void>
  copyFile(from: string, to: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  rm(path: string, options: { force: boolean }): Promise<void>
  mkdir(path: string, options: { recursive: boolean }): Promise<unknown>
  stat(path: string): Promise<{ size: number; mtimeMs: number; isFile(): boolean }>
  readdir(path: string, options?: { recursive: boolean }): Promise<string[]>
}

const parent = (path: string): string => path.slice(0, path.lastIndexOf('/'))

/** Built at run time, like the SQLite modules: edge bundles never load it. */
const nodeFs = (): Promise<Fs> => import(['node', 'fs/promises'].join(':')) as Promise<Fs>

/** Makes the folder of `path` where it is missing: a fresh checkout has no `data/`. */
export const makeFolder = async (path: string): Promise<void> => {
  const folder = /^(.+)[\\/]/.exec(path)?.[1]
  if (folder) await (await nodeFs()).mkdir(folder, { recursive: true })
}

/** Whether the system refused with `code` (`ENOENT`, `EXDEV`). */
const failedWith = (e: unknown, code: string): boolean =>
  e instanceof Error && 'code' in e && e.code === code

/** Says that a store begins empty, which it also does on a server started in another folder than before. */
async function sayNew(f: Fs, root: string): Promise<void> {
  try {
    await f.stat(root)
  } catch (e) {
    if (!failedWith(e, 'ENOENT')) return
    const path: { resolve(path: string): string } = await import(['node', 'path'].join(':'))
    // The folder is made with the first file.
    console.warn(`[fyrqo] new, empty folder for ctx.files: ${path.resolve(root)}`)
  }
}

/** Runs `make`, which puts a file at `path`; makes its folder when that is missing. */
async function into(f: Fs, path: string, make: () => Promise<void>): Promise<void> {
  try {
    await make()
  } catch (e) {
    if (!failedWith(e, 'ENOENT')) throw e
    await f.mkdir(parent(path), { recursive: true })
    await make()
  }
}

/** Moves `temp` to `path`. Whoever reads the old file reads it to its end. */
async function install(f: Fs, temp: string, path: string): Promise<void> {
  try {
    await into(f, path, () => f.rename(temp, path))
  } catch (e) {
    if (!failedWith(e, 'EXDEV')) throw e
    // This folder is on another disk (a mounted volume), where a rename works only from inside it.
    const beside = `${parent(path)}/${META}-${crypto.randomUUID()}`
    try {
      await f.copyFile(temp, beside)
      await f.rename(beside, path)
    } finally {
      await Promise.allSettled([temp, beside].map((file) => f.rm(file, { force: true })))
    }
  }
}

/** Removes what a crash left in the folder of temporary files. A young one can be a write of another process. */
async function removeOld(f: Fs, dir: string): Promise<void> {
  for (const name of await f.readdir(dir)) {
    if (!TEMP.test(name)) continue
    const stat = await f.stat(`${dir}/${name}`)
    if (Date.now() - stat.mtimeMs > DATA_FILES_TEMP_AGE)
      await f.rm(`${dir}/${name}`, { force: true })
  }
}

/** Runs `work` after the writes of `file` that came before: the last one stays, and its type with it. */
async function inTurn(file: string, work: () => Promise<void>): Promise<void> {
  await enter(file, 'short')
  try {
    await work()
  } finally {
    leave(file)
  }
}

/** Files in a folder (`.data/files`), for Bun, Node and Deno servers. */
export function fsFiles(dir: string = DATA_FILES_DIR): FileStore {
  const root = dir.replace(/\/+$/, '')
  const temps = `${root}/${META}/tmp`
  const path = (key: string): string => `${root}/${safeKey(key)}`
  const meta = (key: string): string => `${root}/${META}/${safeKey(key)}.json`

  let fs: Promise<Fs> | undefined
  let cleaned = 0
  const load = (): Promise<Fs> => {
    fs ??= nodeFs().then(async (f) => {
      await sayNew(f, root)
      return f
    })
    if (Date.now() - cleaned > DATA_FILES_TEMP_AGE) {
      cleaned = Date.now()
      fs.then((f) => removeOld(f, temps)).catch(() => {})
    }
    return fs
  }

  /** Writes `data` to a temporary file for `use`, which moves it to its place. When it fails, nothing is left. */
  const throughTemp = async (
    f: Fs,
    data: Uint8Array | string,
    use: (temp: string) => Promise<void>,
  ): Promise<void> => {
    const temp = `${temps}/${crypto.randomUUID()}`
    try {
      await into(f, temp, () => f.writeFile(temp, data))
      await use(temp)
    } catch (e) {
      await f.rm(temp, { force: true }).catch(() => {})
      throw e
    }
  }

  return {
    async get(key) {
      const f = await load()
      // The time before the body: when the file is replaced in between, the tag is not the new file's, and a browser
      // asks again. The other way round it would keep the old body under the tag of the new one.
      const stat = await f.stat(path(key)).catch(() => null)
      if (!stat?.isFile()) return null
      const data = await f.readFile(path(key)).catch((e: unknown) => {
        if (failedWith(e, 'ENOENT')) return null
        throw e
      })
      if (!data) return null
      const type = await f
        .readFile(meta(key), 'utf8')
        .then((t) => (JSON.parse(t) as { type?: string }).type)
        .catch(() => undefined)
      const body = new Response(data).body as ReadableStream<Uint8Array>
      return {
        body,
        ...readers(body),
        size: data.byteLength,
        etag: `"${data.byteLength.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`,
        ...(type ? { type } : {}),
      }
    },
    async put(key, body, options) {
      const f = await load()
      const [file, types] = [path(key), meta(key)]
      const data =
        typeof body === 'string'
          ? body
          : new Uint8Array(
              body instanceof Uint8Array ? body : await new Response(body).arrayBuffer(),
            )
      const type = options?.type ? JSON.stringify({ type: options.type }) : undefined
      const setType = (to: string | undefined): Promise<void> =>
        to === undefined
          ? f.rm(types, { force: true })
          : throughTemp(f, to, (temp) => install(f, temp, types))
      await inTurn(file, () =>
        throughTemp(f, data, async (temp) => {
          const before = await f.readFile(types, 'utf8').catch(() => undefined)
          if (type === before) return install(f, temp, file)
          // The type first: a new file is never there without it.
          await setType(type)
          try {
            await install(f, temp, file)
          } catch (e) {
            await setType(before).catch(() => {})
            throw e
          }
        }),
      )
    },
    async delete(key) {
      const f = await load()
      const file = path(key)
      await inTurn(file, async () => {
        await f.rm(file, { force: true })
        await f.rm(meta(key), { force: true })
      })
    },
    async list(prefix = '') {
      const f = await load()
      const names = await f.readdir(root, { recursive: true }).catch(() => [] as string[])
      const keys: string[] = []
      for (const name of names) {
        const key = name.split('\\').join('/')
        if (key === META || key.startsWith(`${META}/`) || BESIDE.test(key)) continue
        if (!key.startsWith(prefix)) continue
        const stat = await f.stat(`${root}/${key}`).catch(() => null)
        if (stat?.isFile()) keys.push(key)
      }
      return keys.sort()
    },
  }
}
