/**
 * What every workflow keeps to: what a token may do and what runs beside it, the versions used, and what CI compares
 * and keeps. What the Release workflow does is in scripts/release-workflow.test.ts.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { record, records } from '../packages/fyrqo/src/config/guards.ts'
import {
  evaluate,
  fill,
  runStep,
  type Step,
  stepOf,
  workflow,
  workflows,
  writes,
} from './workflow-model.ts'

const ROOT = join(import.meta.dir, '..')
const dir = join(ROOT, '.github', 'workflows')
const all = workflows()
const ci = workflow('ci.yml')

/** Where the steps are that `breaks` a rule. */
const where = (breaks: (step: Step) => boolean): string[] =>
  all.flatMap(({ file, jobs }) =>
    jobs.flatMap(({ id, steps }) =>
      steps.filter(breaks).map((step) => `${file} ${id}: ${step.name.split('\n')[0]}`),
    ),
  )
const uses = (step: Step, action: string): boolean => step.uses.startsWith(`${action}@`)

test('every action in the workflows is pinned to a commit, with its version beside it', () => {
  const loose: string[] = []
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)))
    for (const [i, line] of readFileSync(join(dir, file), 'utf8').split('\n').entries()) {
      const m = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line)
      if (!m?.[1] || m[1].startsWith('./')) continue
      if (!/@[0-9a-f]{40}$/.test(m[1]) || !/#\s*\S/.test(m[2] ?? ''))
        loose.push(`${file}:${i + 1} ${m[1]}`)
    }
  expect(loose).toEqual([])
})

test('the CI run Release waits on uses Linux runners only, so a macOS or Windows queue cannot hold a release', () => {
  const text = readFileSync(join(dir, 'ci.yml'), 'utf8')
  const release = readFileSync(join(dir, 'release.yml'), 'utf8')
  // Release's gate reads the conclusion of ci.yml's run for its commit (a cancelled job fails that run).
  expect(release).toContain('actions/workflows/ci.yml/runs')
  expect(text).not.toMatch(/macos-|windows-/)
  for (const m of text.matchAll(/^\s*runs-on:\s*(.+)$/gm))
    expect(m[1]?.trim()).toBe('ubuntu-latest')
  // The other systems still build, after a merge, in their own workflow.
  const platforms = readFileSync(join(dir, 'platforms.yml'), 'utf8')
  expect(platforms).toContain('macos-latest')
  expect(platforms).toContain('windows-latest')
})

describe('what a token may do', () => {
  /** What may run beside a right to write: none of these installs, builds or tests anything. */
  const SAFE = [
    /^bun --no-install scripts\//,
    /^npm view /,
    /^npm publish .*--ignore-scripts /,
    /^cargo (package|publish) .*--no-verify\b/,
  ]
  const TOOLS =
    /(?:^|[;&|(]|\)\s|\b(?:then|do|else)\s)\s*((?:bunx?|np[mx]|p?npm|yarn|node|deno|cargo|make|pip|python3?|sh|bash|eval|\.\/\S+)(?=\s|$)[^\n|;&)]*)/gm
  /** The commands of a script that run, or could run, what others wrote. */
  const foreign = (script: string): string[] =>
    [...script.replaceAll('\\\n', ' ').matchAll(TOOLS)]
      .map((m) => m[1]?.trim() ?? '')
      .filter((command) => !SAFE.some((rule) => rule.test(command)))

  test('nothing by itself: a job that writes says what', () => {
    const loose = all.filter(
      ({ rights }) => !rights || Object.values(rights).some((r) => r !== 'read'),
    )
    expect(loose.map((flow) => flow.file)).toEqual([])
  })

  test('a job that writes runs no install, build or test, and restores no cache', () => {
    const script =
      'bun install\nbun run build && bunx x\nif [ a ]; then npm ci; fi\n404) cargo test ;;'
    expect(foreign(script)).toEqual([
      'bun install',
      'bun run build',
      'bunx x',
      'npm ci',
      'cargo test',
    ])
    expect(foreign('bun scripts/x.ts | sh\nx=$(node -e 1)')).toHaveLength(3)

    const writing = all.flatMap(({ file, jobs }) =>
      jobs.filter((job) => writes(job).length > 0).map((job) => ({ file, ...job })),
    )
    // The four of Release, CI's `record`, and the two scans.
    expect(writing).toHaveLength(7)
    const found = writing.flatMap(({ file, id, steps }) =>
      steps.flatMap((step) => {
        const cached =
          /cache@/.test(step.uses) ||
          (uses(step, 'oven-sh/setup-bun') && step.with['no-cache'] !== true) ||
          (uses(step, 'actions/setup-node') && step.with['package-manager-cache'] !== false)
        return [...foreign(step.run), ...(cached ? [step.uses] : [])].map(
          (w) => `${file} ${id}: ${w}`,
        )
      }),
    )
    expect(found).toEqual([])
  })

  test('and no checkout leaves a token behind for the steps after it', () => {
    const checkout = (step: Step): boolean => uses(step, 'actions/checkout')
    expect(where(checkout).length).toBeGreaterThan(20)
    expect(where((s) => checkout(s) && s.with['persist-credentials'] !== false)).toEqual([])
  })

  test('only the two jobs that publish have an environment', () => {
    const found = all.flatMap(({ file, jobs }) =>
      jobs.filter((j) => j.environment).map((j) => `${file} ${j.id}: ${j.environment}`),
    )
    expect(found).toEqual(['release.yml publish: npm', 'release.yml crates: crates'])
  })

  test('a script run without installed packages needs none', () => {
    const scripts = all.flatMap(({ jobs }) =>
      jobs.flatMap(({ steps }) =>
        steps.flatMap((s) => [...s.run.matchAll(/bun --no-install (\S+)/g)].map((m) => m[1])),
      ),
    )
    expect([...new Set(scripts)].sort()).toEqual([
      'scripts/preflight-results.ts',
      'scripts/release-plan.ts',
      'scripts/version-pr.ts',
    ])
    const seen = new Set<string>()
    const packages: string[] = []
    const follow = (file: string): void => {
      if (seen.has(file)) return
      seen.add(file)
      const { imports } = new Bun.Transpiler({ loader: 'ts' }).scan(readFileSync(file, 'utf8'))
      for (const { path } of imports) {
        if (path.startsWith('node:') || path === 'bun') continue
        if (path.startsWith('.')) follow(Bun.resolveSync(path, dirname(file)))
        else packages.push(`${relative(ROOT, file)}: ${path}`)
      }
    }
    for (const script of scripts) follow(join(ROOT, script ?? ''))
    expect(packages).toEqual([])
  })
})

describe('the scripts of the steps', () => {
  test('take every value from their environment, so that no text becomes part of a script', () => {
    expect(where((step) => step.run.includes('${{'))).toEqual([])
  })

  test('stop at the first command that fails', () => {
    const lines = (step: Step): string[] => step.run.trim().split('\n')
    const loose = (step: Step) => lines(step).length > 1 && lines(step)[0] !== 'set -euo pipefail'
    expect(where(loose)).toEqual([])
  })

  test('run with the Bun of package.json', () => {
    const manifest = record(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')))
    expect(manifest?.packageManager).toMatch(/^bun@\d+\.\d+\.\d+$/)
    const bun = (step: Step): boolean => uses(step, 'oven-sh/setup-bun')
    expect(where(bun).length).toBeGreaterThan(15)
    const other = (step: Step): boolean =>
      step.with['bun-version-file'] !== 'package.json' || 'bun-version' in step.with
    // And one job with the oldest supported version (scripts/ops-docs.test.ts says which).
    expect(where((step) => bun(step) && other(step))).toEqual([
      'ci.yml oldest-bun: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6',
    ])
  })
})

describe('CI', () => {
  const temp = mkdtempSync(join(tmpdir(), 'fyrqo-workflows-'))
  afterAll(() => rmSync(temp, { recursive: true, force: true }))
  const scope = (values: Record<string, unknown>) => ({
    look: (path: string): unknown => values[path],
    call: (name: string, [list, value]: unknown[]): unknown =>
      name === 'contains' && Array.isArray(list) && list.includes(value),
  })

  test('compares a pull request with its base, and main with its last commit that was green', () => {
    const step = stepOf(ci, 'changes', 'areas')
    const compare = (gh: string, base = ''): string[] => {
      const env = { GITHUB_REPOSITORY: 'o/r', GITHUB_OUTPUT: join(temp, 'output'), PR_BASE: base }
      const { code, calls } = runStep(step, temp, { gh, bun: 'echo ts=true' }, env)
      expect(code).toBe(0)
      return calls
    }
    expect(compare('exit 1', 'ba5e')).toEqual(['bun scripts/affected.ts ba5e'])
    const [asked, compared] = compare("printf '%s\\n' newer older")
    expect(asked).toContain('ci.yml/runs?branch=main&event=push&status=success')
    expect(compared).toBe('bun scripts/affected.ts --green newer older')
    // No answer: a comparison with nothing, which runs everything.
    expect(compare('exit 1')[1]).toBe('bun scripts/affected.ts --green')
  })

  test('runs every commit of main to its end, and only the newest of a pull request', () => {
    const run = (ref: string, sha: string) => {
      const at = scope({ 'github.ref': ref, 'github.sha': sha })
      const { group, 'cancel-in-progress': cancel } = ci.concurrency
      return `${fill(String(group), at)} ${fill(String(cancel), at)}`
    }
    expect(run('refs/heads/main', 'a')).toBe('ci-a false')
    expect(run('refs/heads/main', 'b')).toBe('ci-b false')
    expect(run('refs/pull/7/merge', 'a')).toBe('ci-refs/pull/7/merge true')
    // Release takes them one after the other, and drops none.
    const release = workflow('release.yml').concurrency
    expect(release.queue).toBe('max')
    expect(release['cancel-in-progress']).toBeUndefined()
  })

  const keeper = ci.jobs.find((job) => job.id === 'record')

  test('hands the passes of each preflight job to the one job that writes them', () => {
    const jobs = ci.jobs.filter((j) => j.steps.some((s) => s.run.startsWith('bun run preflight')))
    expect(jobs.map((job) => job.id)).toEqual(keeper?.needs ?? [])
    expect(ci.jobs.filter((job) => writes(job).length > 0)).toEqual(keeper ? [keeper] : [])
    for (const { steps } of jobs) {
      const order = [
        'bun scripts/preflight-results.ts pull',
        'bun run preflight ',
        'bun scripts/preflight-results.ts pack ',
        'actions/upload-artifact@',
      ].map((text) => steps.findIndex((s) => `${s.uses}${s.run}`.startsWith(text)))
      expect(order).not.toContain(-1)
      expect(order).toEqual([...order].sort((a, b) => a - b))
      // Also when a unit failed: the passes of the others hold.
      for (const at of order.slice(2)) expect(steps[at]?.if).toContain('!cancelled()')
    }
  })

  test("keeps them with the base's script, and not for a fork or for Dependabot", () => {
    const keeps = (event: string, results: string[], login = 'one', repo = 'fyrqo/fyrqo') =>
      evaluate(
        keeper?.if ?? '',
        scope({
          'needs.*.result': results,
          'github.event_name': event,
          'github.repository': 'fyrqo/fyrqo',
          'github.event.pull_request.head.repo.full_name': repo,
          'github.event.pull_request.user.login': login,
        }),
      )
    expect(keeps('push', ['success', 'skipped'])).toBe(true)
    expect(keeps('push', ['skipped', 'failure'])).toBe(true)
    expect(keeps('push', ['skipped', 'skipped'])).toBe(false)
    expect(keeps('pull_request', ['success'])).toBe(true)
    expect(keeps('pull_request', ['success'], 'one', 'somebody/fyrqo')).toBe(false)
    expect(keeps('pull_request', ['success'], 'dependabot[bot]')).toBe(false)
    const ref = String(keeper?.steps.find((step) => uses(step, 'actions/checkout'))?.with.ref)
    const pull = { 'github.event.pull_request.base.sha': 'base', 'github.sha': 'merge' }
    expect(fill(ref, scope(pull))).toBe('base')
    expect(fill(ref, scope({ 'github.sha': 'pushed' }))).toBe('pushed')
  })
})

describe('Dependabot', () => {
  const file = record(Bun.YAML.parse(readFileSync(join(ROOT, '.github/dependabot.yml'), 'utf8')))
  const updates = records(file?.updates)

  test('updates every lock file with the tool that wrote it, and the actions', () => {
    const tools = new Map([
      ['bun.lock', 'bun'],
      ['Cargo.lock', 'cargo'],
      ['package-lock.json', 'npm'],
      ['pnpm-lock.yaml', 'npm'],
      ['yarn.lock', 'npm'],
    ])
    // The test registry names every file of the repository.
    const registry = record(JSON.parse(readFileSync(join(ROOT, 'scripts/registry.json'), 'utf8')))
    const locked = Object.keys(record(registry?.files) ?? {}).flatMap((path) => {
      const tool = tools.get(basename(path))
      return tool ? `${tool} ${join('/', dirname(path))}` : []
    })
    expect(locked).toContain('bun /')
    const covered = updates.flatMap((update) =>
      [update.directories ?? update.directory]
        .flat()
        .map((d) => `${update['package-ecosystem']} ${d}`),
    )
    expect(covered.sort()).toEqual([...locked, 'github-actions /'].sort())
  })

  test('lets a new version wait, and puts the small ones into one pull request', () => {
    for (const { cooldown, groups } of updates) {
      expect(record(cooldown)?.['default-days']).toBeGreaterThan(0)
      expect(Object.keys(record(groups) ?? {})).not.toEqual([])
    }
  })
})
