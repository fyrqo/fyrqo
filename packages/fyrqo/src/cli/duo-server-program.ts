/** The functions of `.duo` files for a Rust server, which calls their program itself (RFC 0046). */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { DUORYN_ERROR } from '#config/defaults-duoryn'
import type { ResolvedConfig } from './config.ts'
import { DuoFiles, limitOf, PROGRAM_FILE } from './duo.ts'
import { unitName } from './duo-program.ts'
import type { ServerProgram } from './languages/build.ts'

const SCHEME = 'duo:'

export function duorynProgram(config: ResolvedConfig): ServerProgram {
  const duo = new DuoFiles(config, 'program')
  const { processes, timeLimit } = config.duoryn ?? {}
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
          made.functions.map((fn) => [
            fn.name,
            { unit: unitName(made.name, fn.name), takes: fn.parameters.length },
          ]),
        )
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
