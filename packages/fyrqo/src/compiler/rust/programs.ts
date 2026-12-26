/**
 * Functions of another language that a Rust server calls in a program beside itself (RFC 0046), such as those of `.duo`
 * files. The compiler knows no language: the build says what an import begins with, and which functions are there.
 */
import type { Node } from './emit.ts'
import { rustStr } from './print.ts'

/** One function of a program. */
export interface ProgramFunction {
  /** Its name in the program: `lib/prices.total`. */
  unit: string
  /** How many arguments it takes. */
  takes: number
}

/** The program of an app. */
export interface ProgramOptions {
  /** What its imports begin with: `duo:`. */
  scheme: string
  /** The language, for messages: `Duoryn`. */
  language: string
  /** What its errors are called: `DuorynError`. */
  error: string
  /** The key of its settings in the config: `duoryn`. */
  settings: string
  /** Its file, next to the server's. */
  file: string
  /** The most processes of it, in the whole server. Without, the server decides. */
  processes?: number | undefined
  /** Milliseconds a call may take, 0 for no limit. */
  timeLimit: number
  /** The functions of a module by their names. `from`: the file that imports it. */
  functions: (source: string, from: string) => Promise<ReadonlyMap<string, ProgramFunction>>
}

/** The functions that the modules of an app can call, by what they import. */
export class Programs {
  private readonly known = new Map<string, ReadonlyMap<string, ProgramFunction>>()

  private constructor(private readonly options: ProgramOptions) {}

  /** Reads every module of the program that one of `scans` imports. */
  static async of(
    options: ProgramOptions,
    scans: Iterable<{ file: string; imports: readonly { source: string; node: Node }[] }>,
  ): Promise<Programs> {
    const made = new Programs(options)
    for (const { file, imports } of scans)
      for (const { source, node } of imports)
        if (source.startsWith(options.scheme) && node.importKind !== 'type')
          if (!made.known.has(source)) made.known.set(source, await options.functions(source, file))
    return made
  }

  /** What the name `imported` of the module `source` is, or `undefined` when that is none of the program's. */
  binding(
    source: string,
    imported: string,
  ): { kind: 'program'; callee: string } | 'missing' | undefined {
    const functions = this.known.get(source)
    if (!functions) return undefined
    const found = functions.get(imported)
    if (!found) return 'missing'
    const { language, error } = this.options
    return {
      kind: 'program',
      callee: `fyrqo::program::Function { language: ${rustStr(language)}, error: ${rustStr(error)}, unit: ${rustStr(found.unit)}, name: ${rustStr(imported)}, takes: ${found.takes} }`,
    }
  }

  /** The modules whose functions the Rust of the app calls. */
  used(code: string): string[] {
    return [...this.known]
      .filter(([, all]) =>
        [...all.values()].some(({ unit }) => code.includes(`unit: ${rustStr(unit)},`)),
      )
      .map(([source]) => source)
  }

  /**
   * What tells the server of the program. `beside`: the modules that stay JavaScript, which may call it as well, with
   * processes of their own.
   */
  builder(beside: Iterable<string>): string {
    const { scheme, file, language, settings, processes, timeLimit } = this.options
    const shared = [...beside].some(
      (code) => code.includes(`'${scheme}`) || code.includes(`"${scheme}`),
    )
    return `.program(fyrqo::program::Program { file: ${rustStr(file)}, language: ${rustStr(language)}, settings: ${rustStr(settings)}, processes: ${processes ? `Some(${processes})` : 'None'}, shared: ${shared}, time_limit: ${timeLimit} })`
  }
}
