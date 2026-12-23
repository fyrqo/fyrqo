/**
 * The workflows as data, for their tests, since GitHub alone can run them: the jobs with their rights and steps,
 * which jobs run when others succeed, fail or are skipped, and a step's shell script run on this machine.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { record, records } from '../packages/fyrqo/src/config/guards.ts'

const DIR = join(import.meta.dir, '..', '.github', 'workflows')

/** A step; what it leaves out is empty. */
export interface Step {
  name: string
  if: string
  uses: string
  run: string
  with: Record<string, unknown>
  env: Record<string, unknown>
}

/** What a token may do, by scope: `{ contents: 'read' }`. For `read-all` and `write-all` the scope is `all`. */
export type Rights = Record<string, unknown>

/** A job; `rights` are its own, `undefined` when it has the workflow's. */
export interface Job {
  id: string
  name: string
  needs: string[]
  if: string
  environment: string
  rights: Rights | undefined
  steps: Step[]
}

export interface Workflow {
  file: string
  rights: Rights | undefined
  concurrency: Record<string, unknown>
  jobs: Job[]
}

const text = (v: unknown): string => (v === undefined || v === null ? '' : String(v))

const rights = (permissions: unknown): Rights | undefined =>
  typeof permissions === 'string' ? { all: permissions.replace('-all', '') } : record(permissions)

/** Reads a workflow, its YAML anchors resolved. */
export function workflow(file: string): Workflow {
  const all = record(Bun.YAML.parse(readFileSync(join(DIR, file), 'utf8'))) ?? {}
  const jobs = Object.entries(record(all.jobs) ?? {}).map(([id, value]): Job => {
    const job = record(value) ?? {}
    return {
      id,
      name: text(job.name),
      needs: Array.isArray(job.needs) ? job.needs.map(text) : job.needs ? [text(job.needs)] : [],
      if: text(job.if),
      environment: text(job.environment),
      rights: rights(job.permissions),
      steps: records(job.steps).map((step) => ({
        name: text(step.name ?? step.id ?? step.uses ?? step.run),
        if: text(step.if),
        uses: text(step.uses),
        run: text(step.run),
        with: record(step.with) ?? {},
        env: record(step.env) ?? {},
      })),
    }
  })
  return {
    file,
    rights: rights(all.permissions),
    concurrency: record(all.concurrency) ?? {},
    jobs,
  }
}

/** Every workflow of the repository. */
export const workflows = (): Workflow[] => readdirSync(DIR).map(workflow)

/** What an expression sees: a value by its path (`needs.plan.outputs.npm`), and the functions. */
export interface Scope {
  look: (path: string) => unknown
  call: (name: string, args: unknown[]) => unknown
}

/** The value of one of GitHub's expressions, as far as these workflows use the language. */
export function evaluate(expression: string, scope: Scope): unknown {
  const tokens = expression.match(/&&|\|\||==|!=|[!(),]|'[^']*'|[\w.*-]+/g) ?? []
  let next = 0
  const take = (...wanted: string[]): string | undefined =>
    wanted.includes(tokens[next] ?? '') ? tokens[next++] : undefined
  const either = (): unknown => {
    let value = both()
    while (take('||')) {
      const other = both()
      value = value || other
    }
    return value
  }
  const both = (): unknown => {
    let value = equal()
    while (take('&&')) {
      const other = equal()
      value = value && other
    }
    return value
  }
  const equal = (): unknown => {
    let value = one()
    for (let op = take('==', '!='); op; op = take('==', '!='))
      value = (text(value) === text(one())) === (op === '==')
    return value
  }
  const one = (): unknown => {
    if (take('!')) return !one()
    if (take('(')) {
      const value = either()
      take(')')
      return value
    }
    const token = tokens[next++] ?? ''
    if (token.startsWith("'")) return token.slice(1, -1)
    if (token === 'true' || token === 'false') return token === 'true'
    if (!take('(')) return scope.look(token)
    const args: unknown[] = []
    while (!take(')')) {
      args.push(either())
      take(',')
    }
    return scope.call(token, args)
  }
  const value = either()
  if (next !== tokens.length) throw new Error(`Not understood: ${expression}`)
  return value
}

/** A text with its `${{ }}` parts replaced by their values. */
export const fill = (template: string, scope: Scope): string =>
  template.replace(/\$\{\{(.*?)\}\}/g, (_, expression: string) => text(evaluate(expression, scope)))

/** What a job's token may write: `['contents']`. */
export const writes = (job: Job): string[] =>
  Object.keys(job.rights ?? {}).filter((scope) => job.rights?.[scope] === 'write')

/** The jobs a job waits for, directly or not. */
export function ancestors(jobs: Job[], id: string): string[] {
  const direct = jobs.find((j) => j.id === id)?.needs ?? []
  return [...new Set(direct.flatMap((need) => [need, ...ancestors(jobs, need)]))]
}

/**
 * How each job of a run ends. Those that run succeed, unless `ends` names another result; `outputs` are the jobs'
 * outputs by `job.output`, and `look` answers for everything besides `needs`. A job without a status function in its
 * `if` runs only after every job before it succeeded; a skipped one is not a success.
 */
export function simulate(
  jobs: Job[],
  { ends = {}, outputs = {}, look = () => undefined }: SimulatedRun,
): Record<string, string> {
  const results: Record<string, string> = {}
  for (const job of jobs) {
    const before = ancestors(jobs, job.id).map((id) => results[id])
    if (before.includes(undefined)) throw new Error(`${job.id} stands before a job it needs`)
    const success = before.every((result) => result === 'success')
    const runs = evaluate(job.if.replace(/^\$\{\{(.*)\}\}$/, '$1') || 'true', {
      look: (path) => {
        const [, need = '', kind, name] =
          /^needs\.([\w-]+)\.(result|outputs)\.?(.*)$/.exec(path) ?? []
        if (!need) return look(path)
        if (!job.needs.includes(need)) throw new Error(`${job.id} reads ${path} without needing it`)
        if (kind === 'result') return results[need]
        return results[need] === 'success' ? outputs[`${need}.${name}`] : undefined
      },
      call: (name) => {
        if (name === 'cancelled') return false
        if (name === 'success') return success
        throw new Error(`Not understood: ${name}()`)
      },
    })
    const own = /\b(?:success|failure|cancelled|always)\(/.test(job.if)
    results[job.id] = runs && (own || success) ? (ends[job.id] ?? 'success') : 'skipped'
  }
  return results
}

export interface SimulatedRun {
  ends?: Record<string, string>
  outputs?: Record<string, string>
  look?: (path: string) => unknown
}

/** The step of a job that has this name (or id, or action, or script). */
export function stepOf(flow: Workflow, job: string, name: string): Step {
  const found = flow.jobs.find((j) => j.id === job)?.steps.find((s) => s.name.startsWith(name))
  if (!found) throw new Error(`${flow.file}: no step "${name}" in ${job}`)
  return found
}

/**
 * Runs a step's script as a runner does (`bash -e` on a file), in `dir`. `tools` stand in for commands of the same
 * name: each is a shell script, and what it was called with is in `calls`.
 */
export function runStep(
  step: Step,
  dir: string,
  tools: Record<string, string>,
  env: Record<string, string>,
): { code: number; out: string; calls: string[] } {
  const log = join(dir, 'calls.log')
  writeFileSync(log, '')
  for (const [name, script] of Object.entries(tools))
    writeFileSync(
      join(dir, name),
      `#!/usr/bin/env bash\nprintf '%s\\n' "${name} $*" >> "${log}"\n${script}\n`,
      { mode: 0o755 },
    )
  const file = join(dir, 'step.sh')
  writeFileSync(file, step.run)
  const run = Bun.spawnSync(['bash', '-e', file], {
    cwd: dir,
    env: { HOME: dir, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return {
    code: run.exitCode ?? 1,
    out: `${run.stdout}${run.stderr}`,
    calls: readFileSync(log, 'utf8').split('\n').filter(Boolean),
  }
}
