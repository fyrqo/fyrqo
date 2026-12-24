/** `ctx.files` in a folder: a file is whole at any moment, also when a write fails or the server stopped in one. */
import { afterAll, expect, spyOn, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DATA_FILES_TEMP_AGE } from '../../src/config/defaults.ts'
import { type FileStore, fsFiles } from '../../src/data/index.ts'

const folders: string[] = []
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-files-'))
  folders.push(dir)
  return dir
}
const read = async (files: FileStore, key: string) => {
  const file = await files.get(key)
  return file && { text: await file.text(), type: file.type }
}
/** Every file under `dir`, the store's own too. */
const onDisk = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => statSync(join(dir, name)).isFile())
    .sort()

test('a folder that is not there yet is said once, with its whole path', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const files = fsFiles(`${folder()}/data/../files/`)
    expect(await files.list()).toEqual([])
    await files.put('a.txt', 'a')
    expect(warn.mock.calls).toEqual([
      [`[fyrqo] new, empty folder for ctx.files: ${join(folders.at(-1) ?? '', 'files')}`],
    ])
    await fsFiles(folders.at(-1)).list()
    expect(warn).toHaveBeenCalledTimes(1)
  } finally {
    warn.mockRestore()
  }
})

test('a body that breaks off changes nothing', async () => {
  const dir = folder()
  const files = fsFiles(dir)
  await files.put('a.txt', 'old', { type: 'text/plain' })
  let sent = 0
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (++sent > 3) c.error(new Error('the visitor is gone'))
      else c.enqueue(new Uint8Array(100_000))
    },
  })
  await expect(files.put('a.txt', body, { type: 'image/png' })).rejects.toThrow('is gone')
  expect(await read(files, 'a.txt')).toEqual({ text: 'old', type: 'text/plain' })
  expect(onDisk(dir)).toEqual(['.fyrqo-meta/a.txt.json', 'a.txt'])
})

test.skipIf(process.platform === 'win32')(
  'a write that the disk refuses half way changes nothing',
  async () => {
    const dir = folder()
    const files = fsFiles(dir)
    await files.put('a.txt', 'old', { type: 'text/plain' })
    const store = JSON.stringify(join(import.meta.dir, '../../src/data/index.ts'))
    const code = `
      const { fsFiles } = await import(${store})
      const files = fsFiles(${JSON.stringify(dir)})
      for (const key of ['a.txt', 'new.txt'])
        await files.put(key, 'x'.repeat(5_000_000), { type: 'image/png' }).then(
          () => console.log('written'),
          (e) => console.log(e.code),
        )`
    // The system stops each file at 1000 blocks, as a full disk would: a part of the body is written, then an error.
    const limited = [
      '-c',
      `trap '' XFSZ; ulimit -f 1000; exec "$0" -e "$1"`,
      process.execPath,
      code,
    ]
    const { stdout } = Bun.spawnSync(['sh', ...limited], { stderr: 'inherit' })
    expect(stdout.toString().trim().split('\n')).toEqual(['EFBIG', 'EFBIG'])
    expect(await read(files, 'a.txt')).toEqual({ text: 'old', type: 'text/plain' })
    expect(onDisk(dir)).toEqual(['.fyrqo-meta/a.txt.json', 'a.txt'])
  },
)

test('a file that cannot take its place leaves nothing behind', async () => {
  const dir = folder()
  const files = fsFiles(dir)
  await files.put('a/b.txt', 'b')
  await expect(files.put('a', 'a folder has this name', { type: 'text/plain' })).rejects.toThrow()
  await expect(files.put('a/b.txt/c', 'a file has this name')).rejects.toThrow()
  expect(onDisk(dir)).toEqual(['a/b.txt'])
})

test('of several writes of a file, the last one stays, with its type', async () => {
  const files = fsFiles(folder())
  await Promise.all([
    files.put('a', 'x'.repeat(3_000_000), { type: 'text/plain' }),
    files.put('a', 'deleted next'),
    files.delete('a'),
    files.put('a', '{}', { type: 'application/json' }),
  ])
  expect(await read(files, 'a')).toEqual({ text: '{}', type: 'application/json' })
})

test('what a crash left behind goes at the start, other files stay', async () => {
  const dir = folder()
  const temps = join(dir, '.fyrqo-meta/tmp')
  mkdirSync(temps, { recursive: true })
  const [left, running] = [crypto.randomUUID(), crypto.randomUUID()]
  for (const name of [left, running, 'README']) writeFileSync(join(temps, name), 'half')
  const old = new Date(Date.now() - 2 * DATA_FILES_TEMP_AGE)
  for (const name of [left, 'README']) utimesSync(join(temps, name), old, old)
  // Files of an app's own, with names like the store's.
  const files = fsFiles(dir)
  await files.put(`tmp/${left}`, 'kept')
  for (let n = 0; existsSync(join(temps, left)) && n < 200; n++) await Bun.sleep(10)
  expect(readdirSync(temps).sort()).toEqual([running, 'README'].sort())
  expect(await files.list()).toEqual([`tmp/${left}`])
})

const shm = '/dev/shm'
const otherDisk = existsSync(shm) && statSync(shm).dev !== statSync(tmpdir()).dev
test.skipIf(!otherDisk)('a folder of the store can be on another disk', async () => {
  const dir = folder()
  const disk = mkdtempSync(join(shm, 'fyrqo-files-'))
  try {
    symlinkSync(disk, join(dir, 'uploads'))
    const files = fsFiles(dir)
    await files.put('uploads/a.txt', 'one', { type: 'text/plain' })
    await files.put('uploads/a.txt', 'two', { type: 'text/html' })
    expect(await read(files, 'uploads/a.txt')).toEqual({ text: 'two', type: 'text/html' })
    expect(await files.list()).toEqual(['uploads/a.txt'])
    expect(readdirSync(disk)).toEqual(['a.txt'])
    expect(readdirSync(join(dir, '.fyrqo-meta/tmp'))).toEqual([])
  } finally {
    rmSync(disk, { recursive: true })
  }
})

test('list leaves out a file that is on its way to its place', async () => {
  const dir = folder()
  const files = fsFiles(dir)
  await files.put('uploads/a.txt', 'a')
  writeFileSync(join(dir, `uploads/.fyrqo-meta-${crypto.randomUUID()}`), 'half')
  await files.put('uploads/.fyrqo-meta-notes', 'a name of the app')
  expect(await files.list()).toEqual(['uploads/.fyrqo-meta-notes', 'uploads/a.txt'])
})
