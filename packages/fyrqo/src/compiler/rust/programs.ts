/**
 * Functions of another language that a Rust server calls (RFC 0046), such as those of `.duo` files: in the server itself,
 * or in a program beside it. The compiler knows no language: the build says what an import begins with, which functions
 * are there, and where each runs.
 */
import type { Node } from './emit.ts'
import { rustStr } from './print.ts'

/** One function of a program. */
export interface ProgramFunction {
  /** Its name in the program (`lib/prices.total`), or in its library (`total`). */
  unit: string
  /** How many arguments it takes. */
  takes: number
  /** `inside`: compiled into the server. `none`: it has no form here. Without: in the program beside the server. */
  at?: 'inside' | 'none' | undefined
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
  /** The Rust of a module whose functions are inside the server, with `CODE`. Without, nobody compiles it. */
  library?: ((source: string) => Promise<{ code: string; lines: number }>) | undefined
}

const count = (most: number | undefined): string => (most ? `Some(${most})` : 'None')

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
    if (found.at === 'none') return undefined
    const { language, error } = this.options
    const library = found.at ? `Some(super::${this.libraryName(source)}::LIBRARY)` : 'None'
    return {
      kind: 'program',
      callee: `fyrqo::program::Function { language: ${rustStr(language)}, error: ${rustStr(error)}, unit: ${rustStr(found.unit)}, name: ${rustStr(imported)}, takes: ${found.takes}, library: ${library} }`,
    }
  }

  /** The Rust module of a library: `duo_lib_prices_1`, where the number keeps two files apart. */
  private libraryName(source: string): string {
    const at = [...this.known.keys()].indexOf(source)
    return `${source.replace(/\W+/g, '_').toLowerCase()}_${at}`
  }

  /** The modules whose functions the Rust of the app calls in the program. */
  used(code: string): string[] {
    return [...this.known]
      .filter(([, all]) =>
        [...all.values()].some(({ unit, at }) => !at && code.includes(`unit: ${rustStr(unit)},`)),
      )
      .map(([source]) => source)
  }

  /** Those whose functions it calls inside the server. */
  inside(code: string): string[] {
    return [...this.known.keys()].filter((source) =>
      code.includes(`super::${this.libraryName(source)}::LIBRARY`),
    )
  }

  /** The Rust modules of these. */
  async libraries(sources: readonly string[]): Promise<string[]> {
    const { library, settings, processes, timeLimit } = this.options
    if (!library) return []
    return Promise.all(
      sources.map(async (source) => {
        const { code, lines } = await library(source)
        return `/// \`${source}\`, compiled into the server.
pub mod ${this.libraryName(source)} {
${code}
pub const LIBRARY: fyrqo::wasm::Library = fyrqo::wasm::Library { code: &CODE, lines: ${lines}, settings: ${rustStr(settings)}, processes: ${count(processes)}, time_limit: ${timeLimit} };
}
`
      }),
    )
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
    return `.program(fyrqo::program::Program { file: ${rustStr(file)}, language: ${rustStr(language)}, settings: ${rustStr(settings)}, processes: ${count(processes)}, shared: ${shared}, time_limit: ${timeLimit} })`
  }
}
