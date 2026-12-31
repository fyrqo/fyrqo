/**
 * GitHub's code scanning (CodeQL), run here as `.github/workflows/codeql.yml` runs it, before the push. An alert
 * there fails the pull request ten minutes after the push; `scripts/code-scanning.test.ts` knows two of its
 * patterns, this knows all of them.
 *
 *   bun scripts/codeql.ts        (or `bun run preflight --codeql`)
 *
 * It scans what git tracks (CI scans a fresh checkout, never build output), with the workflow's own `paths-ignore`
 * list, and fails on an alert the main branch does not already have. What main has is asked of GitHub (`gh`): an
 * open or dismissed alert of the same rule in the same file, on a line that main has too: GitHub takes an alert on a
 * changed line for a new one, also where it was dismissed. Without `gh`, every alert counts.
 *
 * Needs the CodeQL CLI (`CODEQL=<path>`, or `codeql` on PATH, or `~/.local/share/codeql-bundle/codeql/codeql`) and
 * Node.js on PATH (its JavaScript extractor runs on it). Only the languages the installed CLI can read are scanned;
 * the others of the workflow are named as not scanned. `CODEQL_RAM` (MB, default 3000) bounds its memory.
 * `CODEQL_ROOT` names another checkout to scan in place of this one.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// Another checkout of the repository can be scanned with this one's script (a branch in a second worktree).
const ROOT = process.env.CODEQL_ROOT
  ? resolve(process.env.CODEQL_ROOT)
  : join(import.meta.dir, '..')
const WORK = join(ROOT, '.preflight', 'codeql')
const WORKFLOW = join(ROOT, '.github', 'workflows', 'codeql.yml')
const RAM = process.env.CODEQL_RAM ?? '3000'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const at = (v: unknown, key: string): unknown => (isRecord(v) ? v[key] : undefined)

/** The CodeQL CLI: `CODEQL`, then PATH, then where its bundle is unpacked by convention. */
export function findCli(): string | undefined {
  const bundled = join(homedir(), '.local', 'share', 'codeql-bundle', 'codeql', 'codeql')
  return process.env.CODEQL || Bun.which('codeql') || (existsSync(bundled) ? bundled : undefined)
}

/** The `config: |` block of the workflow (its `paths-ignore` list), as the YAML file CodeQL reads. */
export function workflowConfig(workflow: string): string {
  const lines = workflow.split('\n')
  const start = lines.findIndex((l) => /^\s*config:\s*\|\s*$/.test(l))
  if (start < 0) return ''
  const indent = (l: string) => l.length - l.trimStart().length
  const block: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && indent(line) <= indent(lines[start] ?? '')) break
    block.push(line)
  }
  const depth = Math.min(...block.filter((l) => l.trim()).map(indent))
  return `${block
    .map((l) => l.slice(depth))
    .join('\n')
    .trim()}\n`
}

/** The languages of the workflow's matrix: `language: [javascript-typescript, rust, actions]`. */
export function workflowLanguages(workflow: string): string[] {
  const found = /^\s*language:\s*\[([^\]]*)\]/m.exec(workflow)
  return (found?.[1] ?? '')
    .split(',')
    .map((l) => l.trim())
    .filter(Boolean)
}

export interface Alert {
  rule: string
  file: string
  line: number
  message: string
}

/** The alerts of a SARIF file. */
export function alertsOf(sarif: unknown): Alert[] {
  return list(at(sarif, 'runs')).flatMap((run) =>
    list(at(run, 'results')).map((result) => {
      const place = at(list(at(result, 'locations'))[0], 'physicalLocation')
      const line = at(at(place, 'region'), 'startLine')
      return {
        rule: text(at(result, 'ruleId')),
        file: text(at(at(place, 'artifactLocation'), 'uri')),
        line: typeof line === 'number' ? line : 0,
        message: text(at(at(result, 'message'), 'text')).split('\n')[0] ?? '',
      }
    }),
  )
}

/** The alerts that main does not have: on a changed line, and per rule and file those beyond the number main has. */
export function newAlerts(
  found: Alert[],
  known: Map<string, number>,
  changed: (alert: Alert) => boolean = () => false,
): Alert[] {
  const left = new Map(known)
  return found.filter((a) => {
    if (changed(a)) return true
    const key = `${a.rule}\t${a.file}`
    const n = left.get(key) ?? 0
    if (n > 0) left.set(key, n - 1)
    return n === 0
  })
}

const run = (cmd: string[], cwd = ROOT) =>
  Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })

/**
 * How many alerts of each `rule\tfile` main still has, from lines of rule, file and the time of its repair. GitHub lists
 * one that was dismissed first and repaired later as dismissed: when it comes back, it is new.
 */
export function stillThere(lines: string, known = new Map<string, number>()): Map<string, number> {
  for (const line of lines.split('\n').filter(Boolean)) {
    const [rule = '', file = '', repaired = ''] = line.split('\t')
    const key = `${rule}\t${file}`
    if (!repaired) known.set(key, (known.get(key) ?? 0) + 1)
  }
  return known
}

/** What main already has, from GitHub: `rule\tfile` → how many. `undefined` when it cannot be asked. */
export function knownOnMain(): Map<string, number> | undefined {
  const remote = run(['git', 'remote', 'get-url', 'origin']).stdout.toString().trim()
  const slug = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(remote)?.[1]
  if (!slug || !Bun.which('gh')) return undefined
  const known = new Map<string, number>()
  for (const state of ['open', 'dismissed']) {
    const asked = run([
      'gh',
      'api',
      '--paginate',
      `repos/${slug}/code-scanning/alerts?tool_name=CodeQL&ref=refs/heads/main&state=${state}&per_page=100`,
      '--jq',
      '.[] | [.rule.id, .most_recent_instance.location.path, .fixed_at] | @tsv',
    ])
    if (asked.exitCode !== 0) return undefined
    stillThere(asked.stdout.toString(), known)
  }
  return known
}

/** Whether main's version of the file lacks the line of an alert. */
function onChangedLine({ file, line }: Alert): boolean {
  const there = run(['git', 'show', `origin/main:${file}`])
  if (there.exitCode !== 0 || line === 0) return false
  const here = readFileSync(join(ROOT, file), 'utf8').split('\n')[line - 1]?.trim()
  return !there.stdout
    .toString()
    .split('\n')
    .some((other) => other.trim() === here)
}

if (import.meta.main) {
  const cli = findCli()
  if (!cli) {
    console.error(
      'CodeQL is not installed. Unpack a bundle from https://github.com/github/codeql-action/releases into\n' +
        '~/.local/share/codeql-bundle (or set CODEQL to the codeql binary), then run this again.',
    )
    process.exit(2)
  }
  const workflow = readFileSync(WORKFLOW, 'utf8')
  const installed = run([cli, 'resolve', 'languages']).stdout.toString()
  const wanted = workflowLanguages(workflow)
  // CodeQL's own name for the JavaScript and TypeScript extractor is `javascript`.
  const has = (l: string) => new RegExp(`^${l.split('-')[0]} `, 'm').test(installed)
  const languages = wanted.filter(has)
  const skipped = wanted.filter((l) => !has(l))
  if (languages.length === 0) {
    console.error(
      `The installed CodeQL reads none of the workflow's languages (${wanted.join(', ')}).`,
    )
    process.exit(2)
  }

  rmSync(WORK, { recursive: true, force: true })
  const source = join(WORK, 'src')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(WORK, 'config.yml'), workflowConfig(workflow))
  const tracked = run(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  for (const file of tracked.stdout.toString().split('\0').filter(Boolean)) {
    // A tracked file that was deleted and not yet committed is not there to copy.
    if (!existsSync(join(ROOT, file))) continue
    mkdirSync(dirname(join(source, file)), { recursive: true })
    cpSync(join(ROOT, file), join(source, file))
  }

  const found: Alert[] = []
  for (const language of languages) {
    const db = join(WORK, `db-${language}`)
    const sarif = join(WORK, `${language}.sarif`)
    const steps = [
      [
        'database',
        'create',
        db,
        `--language=${language}`,
        '--build-mode=none',
        `--source-root=${source}`,
        `--codescanning-config=${join(WORK, 'config.yml')}`,
        '--threads=2',
        `--ram=${RAM}`,
      ],
      [
        'database',
        'analyze',
        db,
        '--format=sarif-latest',
        `--output=${sarif}`,
        '--threads=2',
        `--ram=${RAM}`,
      ],
    ]
    for (const args of steps) {
      const done = run([cli, ...args])
      if (done.exitCode !== 0) {
        console.error(`codeql ${args[0]} ${args[1]} failed for ${language}:`)
        console.error(done.stderr.toString().split('\n').slice(-12).join('\n'))
        process.exit(2)
      }
    }
    const parsed: unknown = JSON.parse(readFileSync(sarif, 'utf8'))
    found.push(...alertsOf(parsed))
  }

  const known = knownOnMain()
  const fresh = known ? newAlerts(found, known, onChangedLine) : found
  for (const a of fresh) console.log(`${a.rule}  ${a.file}:${a.line}  ${a.message}`)
  if (!known) console.log('GitHub could not be asked what main already has: every alert is listed.')
  if (skipped.length > 0)
    console.log(
      `Not scanned (the installed CodeQL has no extractor for them): ${skipped.join(', ')}`,
    )
  console.log(
    `${languages.join(', ')}: ${fresh.length} new alert(s), ${found.length - fresh.length} that main already has`,
  )
  process.exit(fresh.length > 0 ? 1 : 0)
}
