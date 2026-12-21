import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Rename on the same filesystem and flush both the file and the directory. */
export function persist(path: string, data: string, mode = 0o600) {
  const tmp = `${path}.${crypto.randomUUID()}.tmp`
  const fd = openSync(tmp, 'wx', mode)
  try {
    writeFileSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
  const dir = openSync(dirname(path), 'r')
  try {
    fsyncSync(dir)
  } finally {
    closeSync(dir)
  }
}
