/** The functions of `.duo` files for a Rust server, which has them in itself or calls their program (RFC 0046). */
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { NotTranslated, wasmToRust } from '#compiler/wasm'
import { DUORYN_ERROR } from '#config/defaults-duoryn'
import type { ResolvedConfig } from './config.ts'
import { DuoFiles, lacking, limitOf, PROGRAM_FILE } from './duo.ts'
import type { DuoNeeds, DuoOutput } from './duo-compiler.ts'
import { unitName } from './duo-program.ts'
import type { ProgramForms, ServerProgram } from './languages/build.ts'
import { placeOf } from './languages/hosts.ts'

const SCHEME = 'duo:'

/**
 * How the compiler's own JavaScript opens a library: how many lines its source has, where those behind them are of the
 * compiler itself. Before 0.21, `false` in front of them says that it needs no large memory at a fixed place. Since then
 * two behind them say that it keeps nothing from one call to the next, and needs no files. What is not so has a program
 * of its own.
 */
const OPENED = /\bopen\(module, (?:false, (\d+)|(\d+), false, false), /

/** A library as Rust, or `undefined` when only a program of its own can run it. */
function asRust({ js, wasm }: DuoOutput): { code: string; lines: number } | undefined {
  const [, before, since] = OPENED.exec(js) ?? []
  const lines = before ?? since
  if (!lines) return undefined
  try {
    return { code: wasmToRust(readFileSync(wasm)), lines: Number(lines) }
  } catch (error) {
    if (error instanceof NotTranslated) return undefined
    throw error
  }
}

export function duorynProgram(config: ResolvedConfig, forms: ProgramForms): ServerProgram {
  const duo = new DuoFiles(config, 'program', placeOf(config).system)
  const { processes, timeLimit } = config.duoryn ?? {}
  const libraries = new Map<string, ReturnType<typeof asRust>>()
  const isInside = (fn: DuoNeeds, made: DuoOutput): boolean => {
    if (!forms.inside || lacking(fn, 'wasm')) return false
    if (!libraries.has(made.name)) libraries.set(made.name, asRust(made))
    return libraries.get(made.name) !== undefined
  }
  return {
    options: {
      scheme: SCHEME,
      language: 'Duoryn',
      error: DUORYN_ERROR,
      settings: 'duoryn',
      file: PROGRAM_FILE,
      processes,
      timeLimit: limitOf(timeLimit),
      functions: async (source, from) => {
        const made = await duo.read(source.slice(SCHEME.length), from)
        return new Map(
          made.functions.map((fn) => {
            const inside = isInside(fn, made)
            return [
              fn.name,
              {
                unit: inside ? fn.name : unitName(made.name, fn.name),
                takes: fn.parameters.length,
                at: inside ? 'inside' : forms.program ? undefined : 'none',
              },
            ]
          }),
        )
      },
      library: async (source) => {
        const { name } = duo.made(source.slice(SCHEME.length))
        const library = libraries.get(name)
        if (!library) throw new Error(`[fyrqo] ${name}.duo is no part of the server`)
        return library
      },
    },
    plugin: () => duo.plugin({ kind: 'program', at: 'compiled' }),
    write: async (called, dir, on) => {
      rmSync(join(dir, PROGRAM_FILE), { force: true })
      const names = called.map((source) => source.slice(SCHEME.length))
      const files = await duo.writeCompiled(names, dir)
      const problem = files.length ? duo.problem(on) : undefined
      if (problem) throw new Error(problem)
      return files
    },
  }
}
