/**
 * The options that each command reads. Any other stops the command: `--exlude /admin` left out nothing, and the route
 * was served. `init`, `generate`, `add`, `deploy`, `api` and the draft commands of `i18n` check their own.
 */
import { checkOwnArgs, nearestName } from '#config'
import { listOf, type RouteLists } from '#config/paths'
import { resourceFlags } from './resource-options.ts'

/** The options that take a value (`--port 3000`, `--port=3000`): the word after one is no argument of its own. */
export const VALUE_FLAGS: ReadonlySet<string> = new Set([
  ...resourceFlags,
  '--release',
  '--report',
  '--service',
  '--root',
  '--port',
  '--host',
  '--allow-host',
  '--runtime',
  '--system',
  '--include',
  '--exclude',
  '--cf-env',
  '--identifier',
  '--workers',
  '--jobs',
  '--limit',
  '--locale',
  '--route',
  '--min',
  '--from',
  '--target',
])

const LISTS = ['--include', '--exclude']
const APPS = ['--service', '--all']
const SERVED = ['--port', '--host', ...LISTS, ...APPS, ...resourceFlags]
const LOCAL = [...SERVED, '--strict-port', '--runtime', '--system', '--cf-env', '--parallel']
const SETTINGS = ['--json', '--runtime', '--system', ...APPS, ...resourceFlags]
const COVERAGE = [
  '--service',
  '--json',
  '--locale',
  '--route',
  '--min',
  '--ci',
  '--no-ai',
  '--no-fuzzy',
  '--no-fallback',
]

/** By command, `i18n` with its subcommand. */
const OPTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['dev', [...LOCAL, '--allow-host']],
  ['preview', LOCAL],
  ['start', [...SERVED, '--jobs']],
  [
    'build',
    [
      '--runtime',
      '--system',
      '--cf-env',
      '--parallel',
      '--sbom',
      '--report',
      ...LISTS,
      ...APPS,
      ...resourceFlags,
    ],
  ],
  ['config', SETTINGS],
  ['resources', SETTINGS],
  ['routes', ['--service', '--runtime', ...LISTS]],
  ['jobs', ['--service', '--limit']],
  ['check', ['--json', '--targets']],
  ['packages', ['--target', '--check']],
  ['doctor', ['--json']],
  ['info', ['--json']],
  ['sync', ['--workspace', '--workspace-member', '--runtime', '--cf-env']],
  ['migrate', []],
  ['mcp', []],
  ['tauri', ['--service', '--identifier', '--port', '--runtime']],
  ['i18n extract', ['--service', '--json', '--locale', '--route']],
  ['i18n inspect', ['--service', '--json']],
  ['i18n status', COVERAGE],
  ['i18n check', COVERAGE],
  ['i18n diff', COVERAGE],
  ['i18n add', ['--service', '--from']],
  ['i18n prune', ['--service']],
  ['i18n export', ['--service', '--locale']],
])
const EVERY = new Set([...OPTIONS.values()].flat())

/** The options that a command reads, `i18n` those of all its subcommands. */
export function optionsOf(command: string): string[] {
  const own = [...OPTIONS].filter(([name]) => name.split(' ', 1)[0] === command)
  return [...new Set([...own.flatMap(([, names]) => names), '--root'])]
}

/** The commands that run the app: what follows `--` is its own. Of the others some package managers write a `--`. */
const RUNS_APP = ['dev', 'preview', 'start']

/** Stops a command at an option it does not read, and at one that lacks its value (`--exclude "$NOT_SET"`). */
export function checkOptions(args: readonly string[]): void {
  const command = args[0] === 'i18n' ? `i18n ${args[1]}` : (args[0] ?? '')
  const own = OPTIONS.get(command)
  if (!own) return
  const known = [...own, '--root']
  // The other two run the app in their own process, and read their options there too.
  if (command === 'start') checkOwnArgs(args, known)
  const last = RUNS_APP.includes(command) ? args.indexOf('--') : -1
  for (let i = 1; i < (last < 0 ? args.length : last); i++) {
    // A word, a number or a text with spaces is no option.
    const [, name, inline] = /^(--?[a-z][\w-]*)(?:=(.*))?$/is.exec(args[i] ?? '') ?? []
    if (!name) continue
    if (!known.includes(name)) {
      const near = EVERY.has(name) ? undefined : nearestName(name, known)
      throw new Error(
        `[fyrqo] \`fyrqo ${command}\` does not read ${name}${near ? `: did you mean ${near}?` : '. `fyrqo --help` lists the options.'}`,
      )
    }
    if (name === '--parallel') continue
    if (!VALUE_FLAGS.has(name)) {
      if (inline !== undefined) throw new Error(`[fyrqo] ${name} takes no value`)
      continue
    }
    const value = inline ?? args[++i]
    if (
      !value ||
      (inline === undefined && value.startsWith('--')) ||
      (LISTS.includes(name) && !listOf(value))
    )
      throw new Error(`[fyrqo] ${name} needs a value`)
  }
}

/** An option with a list of paths; given twice, both lists count. */
export function pathsOption(args: readonly string[], name: string): string | undefined {
  const lists = args.flatMap((arg, i) =>
    arg === name
      ? [args[i + 1] ?? '']
      : arg.startsWith(`${name}=`)
        ? [arg.slice(name.length + 1)]
        : [],
  )
  return lists.length ? lists.join(',') : undefined
}

/** `backend.routes` with the lists of `fyrqo build --include / --exclude`: a build holds what both of them serve. */
export function withBuildLists(
  own: RouteLists | undefined,
  given: RouteLists | undefined,
): RouteLists | undefined {
  if (!given) return own
  if (own?.include && given.include)
    throw new Error(
      '[fyrqo] --include and `backend.routes.include` are both set, and a build takes one list: narrow the one in fyrqo.config.ts, or start the built server with --include.',
    )
  const include = own?.include ?? given.include
  const exclude = [...(own?.exclude ?? []), ...(given.exclude ?? [])]
  return { ...(include ? { include } : {}), ...(exclude.length ? { exclude } : {}) }
}
