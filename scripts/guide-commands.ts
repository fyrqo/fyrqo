/**
 * The samples of the guide that are no code of an app: the shell can read a command, what it calls of Fyrqo is there
 * (a subcommand, a flag, a script of a new app, a `FYRQO_…` variable), and data parses.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { parseArgs } from '../packages/create-fyrqo/src/options.ts'
import { HELP } from '../packages/fyrqo/src/cli/help.ts'
import { parsePo } from '../packages/fyrqo/src/cli/i18n/po.ts'
import { entryPoints } from './api-docs.ts'
import type { Sample } from './guide-samples.ts'

const ROOT = join(import.meta.dir, '..')
const FYRQO = join(import.meta.dir, '..', 'packages', 'fyrqo', 'src')
const CREATE = join(import.meta.dir, '..', 'packages', 'create-fyrqo', 'src')
const RUST = join(import.meta.dir, '..', 'crates', 'fyrqo', 'src')
const RUST_SERVER = join(import.meta.dir, '..', 'crates', 'fyrqo-server', 'src')

/** How a line of a Dockerfile starts. */
const INSTRUCTIONS =
  /^(?:#.*|FROM|WORKDIR|COPY|RUN|ENV|EXPOSE|USER|CMD|ENTRYPOINT|ARG|LABEL|HEALTHCHECK|VOLUME|SHELL|STOPSIGNAL)\b/

const PARSERS: Record<string, (code: string, name: string) => unknown> = {
  json: (code) => JSON.parse(code),
  jsonc: (code) => Bun.JSONC.parse(code),
  yaml: (code) => Bun.YAML.parse(code),
  toml: (code) => Bun.TOML.parse(code),
  po: (code) => parsePo(code),
  js: (code) => {
    const [error] = parseSync('sample.mjs', code).errors
    if (error) throw new Error(error.message)
  },
  dockerfile: (code) => {
    const wrong = code.split('\n').find((line) => line && !INSTRUCTIONS.test(line))
    if (wrong) throw new Error(`not an instruction: ${wrong}`)
  },
}

/** What is wrong with a data sample. HTML and CSS have no wrong syntax: a browser reads on after it. */
export function dataProblem({ lang, code }: Sample): string | undefined {
  try {
    PARSERS[lang]?.(code, lang)
    return undefined
  } catch (e) {
    return `not ${lang}: ${e instanceof Error ? e.message : String(e)}`
  }
}

const cache = new Map<string, string>()
/** The sources under a folder as one text. */
function sources(dir: string): string {
  const known = cache.get(dir)
  if (known !== undefined) return known
  const text = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(ts|tsx|rs)$/.test(f))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n')
  cache.set(dir, text)
  return text
}

/** The programs of Fyrqo a command can start, and where their flags are read. */
const PROGRAMS = [
  [/^(?:bunx )?fyrqo (?=(\w[\w-]*))/, join(FYRQO, 'cli')],
  [/^(?:bun|node|deno run(?: -\S+)*) (?:dist|server)\S*\.[jt]s/, join(FYRQO, 'serve')],
  [/^\.\/dist\/server\/app/, RUST_SERVER],
] as const

/** The scripts of a new app, and of this repository, whose pages for contributors show them. */
function hasScript(name: string): boolean {
  const own: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const scripts = typeof own === 'object' && own && 'scripts' in own ? own.scripts : {}
  return (
    Object.keys(scripts ?? {}).includes(name) ||
    new RegExp(`^ +'?${name}'?: `, 'm').test(sources(CREATE))
  )
}

/** What is wrong with one command: `words` without the variables before it. */
function wrongWord(command: string): string | undefined {
  const [, script] = /^bun run ([\w:-]+)/.exec(command) ?? []
  if (script && !hasScript(script)) return `no script "${script}" in a new app`
  const starter = /^(?:bun create fyrqo|(?:bunx )?fyrqo init)(.*)$/.exec(command)
  if (starter) {
    const answer = parseArgs((starter[1] ?? '').trim().split(/\s+/).filter(Boolean))
    return typeof answer === 'string' ? answer : undefined
  }
  for (const [starts, dir] of PROGRAMS) {
    const [, subcommand] = starts.exec(command) ?? []
    if (!starts.test(command)) continue
    if (subcommand && !new RegExp(`^  ${subcommand}\\b|alias: ${subcommand}\\b`, 'm').test(HELP))
      return `fyrqo has no command "${subcommand}"`
    const missing = [...command.matchAll(/ --([\w-]+)/g)].find(
      ([, flag]) => !new RegExp(`['"\`](?:--)?${flag}['"=\`]`).test(sources(dir)),
    )
    if (missing) return `nothing reads the flag --${missing[1]}`
  }
  return undefined
}

/** What is wrong with a command sample, with its line in the sample. */
export function commandProblems({ code }: Sample): { line: number; reason: string }[] {
  const { exitCode, stderr } = Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(code) })
  if (exitCode) return [{ line: 0, reason: stderr.toString().trim() }]
  return code.split('\n').flatMap((text, line) =>
    text
      .replace(/(?:^|\s)#.*$/, '')
      .split(/&&|\|\||;|\|/)
      .flatMap((part) => {
        const reason = wrongWord(part.trim().replace(/^(?:\w+=\S* +)+/, ''))
        return reason ? [{ line, reason }] : []
      }),
  )
}

/** The names of Fyrqo in a page, prose included, that nothing has: environment variables and modules. */
export function nameProblems(text: string): { line: number; reason: string }[] {
  const code = sources(FYRQO) + sources(CREATE) + sources(RUST) + sources(RUST_SERVER)
  // `FYRQO_PUBLIC_` in the sources is a prefix: the app chooses the rest.
  const known = new Set([...code.matchAll(/\bFYRQO_[A-Z0-9_]+/g)].map(([name]) => name))
  const prefixes = [...known].filter((name) => name.endsWith('_'))
  const modules = new Set(entryPoints())
  return text.split('\n').flatMap((words, line) => {
    const variables = [...words.matchAll(/\bFYRQO_[A-Z0-9_]+/g)]
      .map(([name]) => name)
      .filter((name) => !known.has(name) && !prefixes.some((p) => name.startsWith(p)))
      .map((name) => `nothing reads the variable ${name}`)
    const imports = [...words.matchAll(/[`'](fyrqo\/[\w/-]+)[`']/g)]
      .map(([, name = '']) => name)
      .filter((name) => !modules.has(name))
      .map((name) => `fyrqo has no module ${name}`)
    return [...variables, ...imports].map((reason) => ({ line: line + 1, reason }))
  })
}
