/**
 * Loaded before the compiler's own tests by `scripts/rust-same.ts`: writes down what each module and app in them
 * compiles to, or why it is refused, by the test's file and line. The tests run as always and see nothing of it.
 */
import { afterAll, mock } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import * as compiler from '../packages/fyrqo/src/compiler/rust/index.ts'
import { type Results, said } from './rust-same-collect.ts'

const { compileRustApp, emitModule } = compiler
const to = process.env.RUST_SAME_OUT
if (!to) throw new Error('scripts/rust-same.ts sets RUST_SAME_OUT')

const results: Results = {}
const times = new Map<string, number>()

/** Enough for a test that calls the compiler through the command line's code. */
const FRAMES = 60

/** The line of the test that called, and how often it did: the same on both sides, as both run the same tests. */
function caller(): string {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = FRAMES
  const at = /([^/()\s]+\.test\.tsx?:\d+)/.exec(new Error().stack ?? '')?.[1] ?? 'a test'
  Error.stackTraceLimit = limit
  const time = (times.get(at) ?? 0) + 1
  times.set(at, time)
  return `${at}, call ${time}`
}

const ROOT = join(import.meta.dir, '..')

/**
 * `text` without what is another one on each side: this checkout's folder, and the name of the folder that a test made
 * for itself, in which `file` is.
 */
function settled(text: string, file: string): string {
  const [made] = relative(tmpdir(), file).split(sep)
  const own = text.replaceAll(ROOT, '')
  return made && made !== '..' ? own.replaceAll(made, '') : own
}

const path = join(ROOT, 'packages/fyrqo/src/compiler/rust/index.ts')
mock.module(path, () => ({
  ...compiler,
  emitModule: (scan: compiler.ModuleScan, options: Parameters<typeof emitModule>[1]): string => {
    const name = caller()
    try {
      const text = emitModule(scan, options)
      results[name] = settled(text, scan.file)
      return text
    } catch (error) {
      results[name] = settled(said(error), scan.file)
      throw error
    }
  },
  compileRustApp: async (options: compiler.RustAppOptions): Promise<compiler.RustApp> => {
    const name = caller()
    try {
      const app = await compileRustApp(options)
      const { staying, ...rest } = app
      const text = JSON.stringify({ ...rest, sources: staying && [...staying.sources] }, null, 1)
      results[name] = settled(text, options.root)
      return app
    } catch (error) {
      results[name] = settled(said(error), options.root)
      throw error
    }
  },
}))

afterAll(() => writeFileSync(to, JSON.stringify(results)))
