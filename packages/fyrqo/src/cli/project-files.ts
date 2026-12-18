import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { within } from '#config/fs'

export interface ProjectFile {
  file: string
  source: string
  before?: string
  /** The only other writable root is a verified contracts package in the same workspace. */
  member?: string
}

export function inspectPath(root: string, file: string) {
  if (root === file || !within(root, file)) throw new Error('Route must be inside the project')
  let dir = root
  for (const part of relative(root, file).split(sep)) {
    dir = join(dir, part)
    const stat = lstatSync(dir, { throwIfNoEntry: false })
    if (!stat) continue
    if (
      stat.isSymbolicLink() ||
      (dir === file ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
    )
      throw new Error(`Refusing to overwrite ${dir}`)
  }
}

export function current(root: string, file: string) {
  inspectPath(root, file)
  return lstatSync(file, { throwIfNoEntry: false }) ? readFileSync(file, 'utf8') : undefined
}

function validate(root: string, entry: ProjectFile) {
  const content = current(entry.member ?? root, entry.file)
  if (entry.before !== content) throw new Error(`Refusing to overwrite ${entry.file}`)
}

/** Check every destination before writing, then roll back our own changes on failure. */
export function writePlan(root: string, files: ProjectFile[], dry: boolean) {
  const names = new Set<string>()
  for (const entry of files) {
    validate(root, entry)
    const name = relative(root, entry.file)
    if (names.has(name)) throw new Error('Duplicate destination: ' + name)
    names.add(name)
  }
  if (!dry) {
    const written: ProjectFile[] = []
    try {
      for (const entry of files) {
        mkdirSync(dirname(entry.file), { recursive: true })
        validate(root, entry)
        writeFileSync(entry.file, entry.source, { flag: entry.before === undefined ? 'wx' : 'w' })
        written.push(entry)
      }
    } catch (error) {
      for (const entry of written.reverse()) {
        if (current(entry.member ?? root, entry.file) !== entry.source) continue
        if (entry.before === undefined) unlinkSync(entry.file)
        else writeFileSync(entry.file, entry.before)
      }
      throw error
    }
  }
  return [...names].join('\n')
}
