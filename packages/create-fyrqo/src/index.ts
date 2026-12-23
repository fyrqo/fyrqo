#!/usr/bin/env bun
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { adapters, argumentsOf, flag, kinds, layouts, parseArgs } from './options.ts'
import { askMissing } from './questions.ts'
import { preset } from './templates.ts'
import { BUN_VERSIONS, EXTRAS, FYRQO_VERSION, SCHEMAS, TYPE_SOURCES } from './versions.ts'

export { type Options, parseArgs } from './options.ts'
export { type Ask, askMissing } from './questions.ts'
export {
  agentsSetup,
  CLOUDFLARE_DEV,
  crateName,
  DEV_DEPENDENCIES,
  rustFiles,
  scaffold,
  workerName,
  wranglerStarter,
} from './scaffold.ts'

export async function setup(input: string[], root?: string) {
  const interactive = Boolean(
    process.stdin.isTTY && !input.includes('--yes') && !input.includes('--dry-run'),
  )
  const inputs = preset(input)
  const choices = await shared(root, inputs, interactive)
  const requested = flag(inputs, 'template')
  if (requested && Object.hasOwn(choices, requested)) {
    const path = choices[requested]
    if (path) inputs[inputs.indexOf('--template') + 1] = path
  }
  const args = await answers(inputs, interactive, root, choices)
  const parsed = parseArgs(args)
  if (typeof parsed === 'string') throw new Error(parsed)
  const target = root ?? resolve(parsed.name)
  if (!root && existsSync(target) && readdirSync(target).length > 0)
    throw new Error(target + ' is not empty.')
  const { initialize } = await import('./initialize.ts')
  const dry = args.includes('--dry-run')
  initialize(parsed, target, FYRQO_VERSION, dry)
  // An existing project keeps its package manager and repository. Custom templates need review first.
  if (dry || root || parsed.template) return
  if (
    !args.includes('--no-git') &&
    Bun.which('git') &&
    Bun.spawnSync(['git', 'rev-parse', '--is-inside-work-tree'], {
      cwd: target,
      stdio: ['ignore', 'ignore', 'ignore'],
    }).exitCode !== 0
  )
    await run(target, ['git', 'init', '--quiet'])
  if (!args.includes('--no-install')) await run(target, [process.execPath, 'install'])
}

async function run(cwd: string, args: string[]) {
  const status = await Bun.spawn(args, { cwd, stdio: ['inherit', 'inherit', 'inherit'] }).exited
  if (status) throw new Error(`${args[1]} failed in ${cwd}. Your files are ready to inspect.`)
}

async function shared(
  root: string | undefined,
  input: string[],
  interactive: boolean,
): Promise<Record<string, string>> {
  if (!root || !(interactive || flag(input, 'template'))) return {}
  const file = join(root, 'fyrqo.config.ts')
  if (!existsSync(file)) return {}
  const module: unknown = await import(file)
  if (!module || typeof module !== 'object' || !('default' in module)) return {}
  const config = module.default
  if (!config || typeof config !== 'object' || !('create' in config)) return {}
  const setup = config.create
  if (!setup || typeof setup !== 'object' || !('templates' in setup)) return {}
  const templates = setup.templates
  if (!templates || typeof templates !== 'object') return {}
  return Object.fromEntries(
    Object.entries(templates).map(([name, value]) => {
      if (typeof value !== 'string') throw new Error('Expected a path for create.templates.' + name)
      return [name, value.startsWith('https://') ? value : resolve(root, value)]
    }),
  )
}

async function answers(
  input: string[],
  interactive: boolean,
  root: string | undefined,
  templates: Record<string, string>,
) {
  const supplied = argumentsOf(input)
  if (typeof supplied === 'string') throw new Error(supplied)
  if (root && supplied.name) throw new Error('Use --root to select the project directory')
  const given = root ? [root, ...input] : input
  if (interactive) {
    const { createInterface } = await import('node:readline/promises')
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      return await askMissing(given, (q) => rl.question(q), templates, !!root)
    } finally {
      rl.close()
    }
  }
  return given
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2)
    if (args.includes('--help') || args.includes('-h'))
      console.log(
        `bun create fyrqo [directory] [--kind ${kinds.join('|')}] [--layout ${layouts.join('|')}]
  [--types ${TYPE_SOURCES.join('|')}] [--schema ${SCHEMAS.join('|')}] [--api-dir path|none]
  [--adapter ${adapters.join('|')}] [--backend ts|rust] [--include paths] [--exclude paths]
  [--with ${EXTRAS.join(',')}] [--preset file.json] [--template folder|https-url]
  [--dry-run] [--yes] [--no-install] [--no-git]`,
      )
    // An older one would create the app, and then run none of its commands.
    else if (!Bun.semver.satisfies(Bun.version, BUN_VERSIONS))
      throw new Error(
        `Fyrqo needs Bun ${BUN_VERSIONS.replace('>=', '')} or newer, this is ${Bun.version}: run \`bun upgrade\``,
      )
    else await setup(args)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
