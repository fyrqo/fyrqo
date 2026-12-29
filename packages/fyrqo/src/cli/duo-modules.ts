/** The `.duo` files that a server in Duoryn is compiled with: those of the app and those of packages. */
import { relative } from 'node:path'
import { text } from '#compiler/duoryn'
import { duoSources } from './duo-compiler.ts'
import { boundCalls, type NativeFile } from './duo-natives.ts'

/** What the program has of them. */
export interface DuoModules {
  readonly modules: number
  /** The functions that call theirs. */
  readonly code: readonly string[]
  /** The permissions that they need. */
  readonly needs: readonly string[]
}

/** The files as modules `m0`, `m1` … of the program. `code`: the functions that call those of the app. */
export function duoModules(
  app: readonly NativeFile[],
  packages: readonly NativeFile[],
  code: readonly string[],
) {
  const files = [...app, ...packages]
  const needsOf = ({ output }: NativeFile): string[] => output.functions.flatMap((fn) => fn.needs)
  const duo: DuoModules = {
    modules: files.length,
    code: [...code, ...boundCalls(packages, app.length)],
    needs: files.flatMap(needsOf),
  }
  return {
    duo,
    /** `duoryn.toml` of a program in the folder `from`. */
    settings: (from: string): string =>
      `[dependencies]\n${files
        .map((of, i) => {
          const uses = [...new Set(needsOf(of))].sort()
          const allowed = uses.length ? `, uses = [${uses.map(text).join(', ')}]` : ''
          return `m${i} = { path = ${text(relative(from, of.file).replaceAll('\\', '/'))}${allowed} }\n`
        })
        .join('')}`,
    sources: new Map(files.flatMap(({ file }) => [...duoSources(file)])),
  }
}
