import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { argumentsOf, flag, valueFlags } from './options.ts'

/** JSON only. A preset cannot run code, change the output directory or enable writes in a preview. */
export function preset(args: string[]) {
  const parsed = argumentsOf(args)
  if (typeof parsed === 'string') throw new Error(parsed)
  const file = flag(args, 'preset')
  if (!file) return args
  const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Expected a JSON object in --preset')
  const result = [...args]
  for (const [key, input] of Object.entries(data)) {
    const name = key === 'apiDir' ? 'api-dir' : key
    if (['git', 'install'].includes(name) && typeof input === 'boolean') {
      if (!input && !args.includes('--no-' + name)) result.push('--no-' + name)
      continue
    }
    if (name === 'preset' || !valueFlags.includes(name))
      throw new Error('Unknown preset field: ' + key)
    if (flag(args, name)) continue
    let value: unknown = input
    if (
      Array.isArray(value) &&
      ['include', 'exclude', 'with'].includes(name) &&
      value.every((s) => typeof s === 'string')
    ) {
      if (!value.length) continue
      value = value.join(',')
    }
    if (typeof value !== 'string') throw new Error('Expected a string for ' + key)
    if (name === 'template' && !value.startsWith('https://')) value = resolve(dirname(file), value)
    result.push('--' + name, String(value))
  }
  return result
}

const skipped = new Set([
  '.git',
  'node_modules',
  '.fyrqo',
  'target',
  'dist',
  '.npmrc',
  '.env',
  '.bunfig.toml',
  'bunfig.toml',
  '.netrc',
  '.git-credentials',
  '.ssh',
  '.dev.vars',
  '.yarnrc.yml',
])

function copy(source: string, target: string) {
  if (!lstatSync(source).isDirectory()) throw new Error('Expected a local template directory')
  mkdirSync(target, { recursive: true })
  for (const file of readdirSync(source, { withFileTypes: true })) {
    const name = file.name
    if (
      skipped.has(name.toLowerCase()) ||
      /^\.dev\.vars\./i.test(name) ||
      (/^\.env\./i.test(name) && name !== '.env.example')
    )
      continue
    if (name.includes('\\') || Array.from(name).some((char) => char.charCodeAt(0) < 32))
      throw new Error('Invalid template file name')
    const from = join(source, name)
    const to = join(target, name)
    if (file.isDirectory()) copy(from, to)
    else if (file.isFile()) copyFileSync(from, to)
    else throw new Error('Refusing symbolic link or special file in template: ' + name)
  }
}

/** Materialize a local folder or a shallow HTTPS checkout. Never install or run a template here. */
export function template(source: string, target: string) {
  const temp = mkdtempSync(join(tmpdir(), 'fyrqo-template-'))
  try {
    if (source.startsWith('https://')) {
      const url = new URL(source)
      if (url.username || url.password || url.search || url.hash)
        throw new Error('Use a credential-free HTTPS Git URL')
      source = join(temp, 'source')
      const run = Bun.spawnSync(
        ['git', 'clone', '--quiet', '--depth=1', '--no-recurse-submodules', '--', url.href, source],
        {
          env: { ...process.env, GIT_ALLOW_PROTOCOL: 'https', GIT_TERMINAL_PROMPT: '0' },
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      )
      if (run.exitCode !== 0) throw new Error('Could not clone the HTTPS template')
    } else if (!existsSync(source))
      throw new Error('Use a local folder or an HTTPS Git URL for --template')
    if (!lstatSync(join(source, 'package.json'), { throwIfNoEntry: false })?.isFile())
      throw new Error('Expected a package.json in the template')
    mkdirSync(target, { recursive: true })
    const origin = realpathSync(source) + sep
    if ((realpathSync(target) + sep).startsWith(origin))
      throw new Error('The template cannot contain the staging directory')
    copy(source, target)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
