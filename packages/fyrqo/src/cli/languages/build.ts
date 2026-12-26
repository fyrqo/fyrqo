/** What a build does with the languages of `index.ts`: it opens each one, and knows none by name. */
import type { BunPlugin } from 'bun'
import type { ProgramOptions } from '#compiler/rust'
import type { ResolvedConfig } from '../config.ts'
import type { CrateInfo } from '../crates.ts'
import { isNative } from '../runtimes.ts'
import { placeOf } from './hosts.ts'
import { LANGUAGES } from './index.ts'
import {
  type Choice,
  choiceLine,
  choose,
  type Form,
  HOSTS,
  type Language,
  NoForm,
  type Place,
} from './matrix.ts'

/** The build that a language is opened for. */
export interface LanguageUse {
  config: ResolvedConfig
  /** Where the server's bundle goes. */
  serverDir: string
  /** `dev`: the dev server. `test`: `loadApp`. Both run here, whatever the build is for. */
  runs?: 'dev' | 'test' | undefined
  /** The app's crates, which the build reads for its Rust endpoints too. */
  crates: CrateInfo[]
  /** The addon that the dev server has compiled. */
  addon?: string | undefined
  /** The form in which the functions run where the server is deployed. */
  choice: () => Choice
}

/** One language in one build. */
export interface LanguageBuild {
  /** Resolves its imports in the server's bundle. */
  server: BunPlugin
  /** What the server has to be bundled for, when it can only run there. */
  target?: 'bun'
  /** The same for the browser's. `address`: takes a file to the browser's, and says where it is. */
  browser?: (address: (file: string, module: string) => string) => BunPlugin
  /** The other files that a module of it is made of. */
  sources?: (file: string) => readonly string[]
  /** After both bundles: what stops the build, such as a function that needs what its host has not. */
  problem?: () => string | undefined
  /** After a build that is good: the types of its functions. */
  written?: () => void
  /** The lines that say how each file runs. */
  lines?: () => string[]
}

/** Where a compiled server can have a language's functions. */
export interface ProgramForms {
  /** In the server itself. */
  inside: boolean
  /** In a program beside it, which has what only a program of its own can have. */
  program: boolean
}

/** A language's functions in a compiled server, and its program beside that. */
export interface ServerProgram {
  /** What the compiler has to know of it. */
  options: ProgramOptions
  /** Resolves its imports in the JavaScript that runs beside the server, which calls the same program. */
  plugin: () => BunPlugin
  /**
   * Writes the program to `dir`, the folder of the server, with the modules that the compiled code calls and those of
   * the JavaScript. `on`: the host, for an error. Returns the names of its files.
   */
  write: (called: readonly string[], dir: string, on: string) => Promise<string[]>
}

/** The program that a compiled server of this build calls, with its form. */
export interface ChosenProgram extends ServerProgram {
  /** Writes it, and says how each file runs. */
  build: (called: readonly string[], dir: string) => Promise<string[]>
  /** The lines that say it of files which are in the server itself. */
  lines: (inside: readonly string[]) => string[]
}

/**
 * The program for the Rust server of a build, or `undefined` where its functions have another form. An app that runs as
 * TypeScript asks whether all of it compiles: a Rust server calls such a function on every system, by itself or through
 * the JavaScript beside it.
 */
export async function programOf(
  config: ResolvedConfig,
  languages: readonly Language[] = LANGUAGES,
): Promise<ChosenProgram | undefined> {
  const language = languages.find(({ program }) => program)
  if (!language?.program) return undefined
  const compiled = isNative(config.backend.runtime)
  // The compiler says of the code that calls one that it has no form.
  const best = compiled ? formOf(language, config) : undefined
  const inside = best?.form === 'inside'
  const choice = inside ? formOf(language, config, 'inside') : best
  const beside = !compiled || choice?.form === 'program'
  if (!inside && !beside) return undefined
  const program = await language.program(config, { inside, program: beside })
  return {
    ...program,
    build: async (called, dir) => {
      const files = beside ? await program.write(called, dir, HOSTS.rust) : []
      return choice ? files.map((file) => choiceLine(file, choice)) : []
    },
    lines: (sources) =>
      sources.map((source) =>
        choiceLine(`${source.slice(language.scheme.length)}.${language.scheme.slice(0, -1)}`, {
          form: 'inside',
        }),
      ),
  }
}

/** What `choose` says, or `undefined` where the language has no form. */
function formOf(language: Language, config: ResolvedConfig, without?: Form): Choice | undefined {
  try {
    return choose(language, placeOf(config), without)
  } catch (error) {
    if (error instanceof NoForm) return undefined
    throw error
  }
}

/** Browser code can't import a language that has no form there. */
function serverOnly({ scheme }: Language): BunPlugin {
  return {
    name: `fyrqo:${scheme.slice(0, -1)}-client`,
    setup(build) {
      build.onResolve({ filter: new RegExp(`^${scheme}`) }, (args) => {
        throw new Error(
          `${args.importer}: \`${args.path}\` runs on the server; islands can't import it. Call it in a loader and pass the result as props.`,
        )
      })
    },
  }
}

/** The form of a language for a place, or an error that names both. */
export function chosen(language: Language, place: Place): Choice {
  try {
    return choose(language, place)
  } catch (error) {
    if (!(error instanceof NoForm)) throw error
    throw new Error(`[fyrqo] ${language.name} can't run on ${HOSTS[place.host]}: ${error.message}.`)
  }
}

/** All languages of one build. */
export interface OpenLanguages {
  target: 'bun' | undefined
  server: BunPlugin[]
  browser: (address: (file: string, module: string) => string) => BunPlugin[]
  sources: (file: string) => readonly string[]
  problem: () => string | undefined
  written: () => void
  lines: () => string[]
}

export async function openLanguages(
  use: Omit<LanguageUse, 'choice'>,
  languages: readonly Language[] = LANGUAGES,
): Promise<OpenLanguages> {
  const place = placeOf(use.config)
  const open: [Language, LanguageBuild][] = []
  // One after the other: each may start a compiler that takes all processors.
  for (const language of languages) {
    let choice: Choice | undefined
    const of = { ...use, choice: () => (choice ??= chosen(language, place)) }
    open.push([language, await language.open(of)])
  }
  const all = open.map(([, build]) => build)
  return {
    target: all.find(({ target }) => target)?.target,
    server: all.map(({ server }) => server),
    browser: (address) =>
      open.map(([language, { browser }]) => browser?.(address) ?? serverOnly(language)),
    sources: (file) => all.flatMap(({ sources }) => sources?.(file) ?? []),
    problem: () => all.flatMap(({ problem }) => problem?.() ?? [])[0],
    written: () => {
      for (const { written } of all) written?.()
    },
    lines: () => all.flatMap(({ lines }) => lines?.() ?? []),
  }
}
