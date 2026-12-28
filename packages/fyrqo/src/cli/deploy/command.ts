import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isRecord } from '#config/guards'
import { type ConfigOverrides, loadConfig, type ResolvedConfig } from '../config.ts'
import { appNames } from '../forms.ts'
import { resourceFlags } from '../resource-options.ts'
import { chooseApps, runApps } from '../services.ts'
import { onEachSignal } from '../signals.ts'
import { usesOf } from '../worker-state.ts'
import {
  isAction,
  type Journal,
  nextChange,
  type Plan,
  planFor,
  revision,
  switchRelease,
} from './engine.ts'
import { persist } from './files.ts'
import { deploymentDir, hostDriver, requestHost } from './host.ts'
import { pendingCounts, withPeers } from './peers.ts'
import { proxyRequest, serveProxy } from './proxy.ts'
import { managedRuntime, managedUnits } from './runtime.ts'

interface Selection {
  names: string[]
  all: boolean
  parallel: number
  flags: string[]
}

function readStatus(dir: string, plan: Plan) {
  const file = join(dir, 'journal.json')
  if (!existsSync(file)) return undefined
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (
    !isRecord(raw) ||
    !isRecord(raw.change) ||
    raw.change.service !== plan.service ||
    raw.change.target !== plan.target ||
    !Array.isArray(raw.steps) ||
    (raw.failed !== undefined && !isAction(raw.failed))
  )
    throw new Error('Invalid deployment journal')
  const steps: Journal['steps'] = []
  for (const step of raw.steps) {
    if (!isRecord(step) || !isAction(step.phase) || typeof step.time !== 'string')
      throw new Error('Invalid deployment step')
    steps.push({ phase: step.phase, time: step.time })
  }
  return {
    change: raw.change,
    status: raw.status,
    steps,
    failed: raw.failed,
    pending: raw.pending === undefined ? undefined : pendingCounts(raw.pending),
    closed: typeof raw.closed === 'number' ? raw.closed : undefined,
  }
}

async function inspect(dir: string, plan: Plan) {
  const active = await requestHost(dir, 'inspect', plan)
  const slot = active.slot
  const generation = active.generation
  if (
    (slot !== 'blue' && slot !== 'green') ||
    typeof generation !== 'number' ||
    !Number.isSafeInteger(generation) ||
    generation < 0
  )
    throw new Error('Expected an initialized active slot and generation')
  return {
    slot,
    generation,
    revision: revision(active.revision),
    previous: active.previous === undefined ? undefined : revision(active.previous),
    healthy: active.healthy === true,
  } as const
}

function restore(plan: Plan, record: ReturnType<typeof readStatus>): Journal {
  if (!record || !['pending', 'incomplete'].includes(String(record.status)))
    throw new Error('No interrupted deployment')
  const c = record.change
  if (
    (c.from !== 'blue' && c.from !== 'green') ||
    typeof c.id !== 'string' ||
    typeof c.generation !== 'number' ||
    !Number.isSafeInteger(c.generation) ||
    typeof c.digest !== 'string' ||
    (!/^sha256:[0-9a-f]{64}$/.test(c.digest) &&
      !(c.digest === '' && record.steps.every((s) => s.phase === 'check'))) ||
    c.runtime !== plan.runtime ||
    c.peers !== plan.peers ||
    !isDeepStrictEqual(c.proxy, plan.proxy) ||
    !isDeepStrictEqual(c.resources, plan.resources) ||
    c.to !== (c.from === 'blue' ? 'green' : 'blue') ||
    c.isolation !== plan.isolation ||
    c.state !== plan.state ||
    c.version !== 1
  )
    throw new Error('Cannot recover a changed deployment policy or unknown release')
  const change = nextChange(
    plan,
    c.from,
    revision(c.previous),
    c.generation - 1,
    revision(c.revision),
  )
  return {
    change: { ...change, id: c.id, digest: c.digest },
    steps: record.steps,
    ...(record.pending && record.steps.some((s) => s.phase === 'drain')
      ? { pending: record.pending }
      : {}),
    status: 'pending',
  }
}

async function withLock<T>(dir: string, work: () => Promise<T>) {
  const path = join(dir, 'deploy.lock')
  try {
    writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 })
  } catch {
    throw new Error(`Deployment locked at ${path}. Check the owner before removing a stale lock.`)
  }
  try {
    return await work()
  } finally {
    unlinkSync(path)
  }
}

async function execute(
  op: string,
  plan: Plan,
  root: string,
  home: string | undefined,
  release: string | undefined,
  json: boolean,
) {
  if (op === 'plan') return plan
  const dir = deploymentDir(root, home, plan)
  if (op === 'proxy') {
    const initial = await inspect(dir, plan)
    if (!initial.healthy)
      throw new Error('The operator must confirm the initial backend is healthy')
    const prior = readStatus(dir, plan)
    const switching =
      prior &&
      ['pending', 'incomplete'].includes(String(prior.status)) &&
      prior.steps.some((step) => step.phase === 'promote')
    const change = switching ? restore(plan, prior).change : undefined
    const pending = change
      ? { slot: change.to, revision: change.revision, generation: change.generation }
      : undefined
    const proxy = await serveProxy(dir, plan, initial, pending)
    onEachSignal(() => void proxy.stop())
    return { service: plan.service, listening: plan.proxy?.listen }
  }
  if (op === 'logs') {
    const journal = readStatus(dir, plan)
    return {
      service: plan.service,
      status: journal?.status,
      steps: journal?.steps,
      failed: journal?.failed,
      pending: journal?.pending,
      closed: journal?.closed,
    }
  }
  if (['status', 'verify', 'doctor'].includes(op)) {
    const active = await inspect(dir, plan)
    const record = readStatus(dir, plan)
    if (op === 'verify' && !active.healthy) throw new Error(`${plan.service} is not healthy`)
    const traffic = plan.proxy ? await proxyRequest(dir, plan) : undefined
    if (
      traffic &&
      op !== 'status' &&
      (traffic.slot !== active.slot ||
        traffic.revision !== active.revision ||
        traffic.generation !== active.generation)
    )
      throw new Error('Proxy disagrees with active release')
    return {
      ...plan,
      active,
      traffic,
      transaction: record?.status,
      failed: record?.failed,
      pending: record?.pending,
    }
  }
  return withLock(dir, async () => {
    const prior = readStatus(dir, plan)
    if (op !== 'recover' && prior && prior.status !== 'live' && prior.status !== 'aborted')
      throw new Error('Unfinished deployment, reconcile it with deploy recover first')
    if (op === 'cleanup') {
      await requestHost(dir, 'cleanup', plan)
      return { service: plan.service, cleaned: true }
    }
    let journal: Journal
    if (op === 'recover') journal = restore(plan, prior)
    else {
      const active = await inspect(dir, plan)
      const next = op === 'rollback' ? active.previous : release
      if (!next)
        throw new Error(
          op === 'rollback' ? 'No previous release' : 'Use --release <full Git revision>',
        )
      const change = nextChange(plan, active.slot, active.revision, active.generation, next)
      journal = { change, status: 'pending', steps: [] }
    }
    const save = (j: Journal) => {
      persist(join(dir, 'journal.json'), `${JSON.stringify(j)}\n`)
      if (!json)
        console.error(`  ${plan.service} · ${j.steps.at(-1)?.phase ?? j.status} · ${j.status}`)
    }
    const units = managedUnits(dir)
    await switchRelease(
      journal,
      managedRuntime(units, withPeers(dir, hostDriver(dir, plan, units), journal, save)),
      save,
      op === 'recover',
    )
    const { closed } = journal
    if (closed && !json)
      console.error(
        `  ${plan.service} · closed ${closed} ${closed === 1 ? 'connection' : 'connections'} to the previous release, still open after ${plan.drainTimeout} ms`,
      )
    return {
      service: plan.service,
      status: journal.status,
      pending: journal.pending,
      closed,
      release: journal.status === 'live' ? journal.change.revision : journal.change.previous,
    }
  })
}

/** For the start of the built-in proxy: whether the app's limits take all visitors for one, with what helps. */
function addressNote(config: ResolvedConfig): string | undefined {
  const { trustProxy, proxyProtocol } = config.server
  if (trustProxy || proxyProtocol || !usesOf(config).limits) return undefined
  return `${config.service?.name}: rateLimit takes all visitors for one, since the app sees the proxy's address for each. Let an HTTP proxy or a load balancer in front name them, and set server.trustProxy or server.proxyProtocol: https://www.fyrqo.com/docs/blue-green#visitors-addresses`
}

/** Resolve the whole selection before making a change, then serialize unless explicitly bounded. */
export async function deployCommand(
  root: string,
  op: string,
  selection: Selection,
  overrides: ConfigOverrides,
) {
  const { names, flags, parallel, all } = selection
  if (
    ![
      'plan',
      'proxy',
      'apply',
      'rollback',
      'status',
      'logs',
      'verify',
      'doctor',
      'recover',
      'cleanup',
    ].includes(op)
  )
    throw new Error(
      'Expected deploy plan, proxy, apply, rollback, status, logs, verify, doctor, recover or cleanup',
    )
  const valued = ['--root', '--release', ...resourceFlags]
  for (let i = 0; i < flags.length; i++) {
    const arg = flags[i] ?? ''
    if (['--json', '--all'].includes(arg)) continue
    if (valued.includes(arg)) {
      const value = flags[++i]
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`)
    } else if (!valued.some((f) => arg.startsWith(`${f}=`) && arg.length > f.length + 1))
      throw new Error(`Unknown deployment option ${arg}`)
  }
  const app = await loadConfig(root)
  const mutating = ['apply', 'rollback', 'recover', 'cleanup'].includes(op)
  let selected = names
  if (!names.length) {
    const explicitAll = flags.includes('--all')
    if (!all && mutating) {
      const choice = chooseApps(app.services, app.defaultService)
      if (!choice) return
      selected = choice
      if (
        !selected.length &&
        Object.keys(app.services).length > 1 &&
        (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI)
      )
        throw new Error('Select a service, configure defaultService or use --all')
    } else if (all && mutating && !explicitAll)
      throw new Error('Use --all to deploy every service in parallel')
  }
  selected = appNames(app.services, selected)
  const plans: Plan[] = []
  for (const name of selected.length ? selected : Object.keys(app.services)) {
    const config = await loadConfig(root, 'production', overrides, name)
    if (!config.deploy && !selected.length) continue
    plans.push(planFor(config))
    const note = op === 'proxy' && addressNote(config)
    if (note) console.warn(`[fyrqo] ${note}`)
  }
  if (!plans.length) throw new Error('No named services enabled for deployment')
  if (op === 'proxy' && plans.length !== 1) throw new Error('Run one proxy process per service')
  const json = flags.includes('--json')
  const release =
    flags.find((s) => s.startsWith('--release='))?.slice('--release='.length) ??
    (flags.includes('--release') ? flags[flags.indexOf('--release') + 1] : undefined)
  if (op !== 'apply' && release !== undefined)
    throw new Error('--release is only valid for deploy apply')
  if (op === 'apply') revision(release)
  const home = process.env.FYRQO_DEPLOY_HOME
  const results: unknown[] = []
  await runApps(plans, parallel, async (plan, i) => {
    results[i] = await execute(op, plan, root, home, release, json)
  })
  console.log(JSON.stringify(results, null, json ? undefined : 2))
}
