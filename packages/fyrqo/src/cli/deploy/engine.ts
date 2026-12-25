import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import * as d from '#config/all-defaults'
import type { ResolvedConfig } from '../config.ts'
import { jobFiles } from '../jobs-build.ts'
import type { Deployment, Resources } from '../resource-options.ts'
import { isNative } from '../runtimes.ts'
import { ownDrivers } from '../worker-state.ts'
import { checkRoute, parseRoute, proxyOptions } from './proxy.ts'

export type Slot = 'blue' | 'green'
const actions = [
  'inspect',
  'check',
  'stage',
  'attest',
  'warm',
  'probe',
  'prepare',
  'armed',
  'retire',
  'sync',
  'freeze',
  'seal',
  'route',
  'promote',
  'activate',
  'verify',
  'drain',
  'abort',
  'cleanup',
] as const
export type Action = (typeof actions)[number]
export function isAction(value: unknown): value is Action {
  return actions.some((action) => action === value)
}
export interface Plan {
  proxy?: ReturnType<typeof proxyOptions>
  peers?: boolean
  version: 1
  service: string
  target: string
  isolation: NonNullable<Deployment['isolation']>
  state: NonNullable<Deployment['state']>
  resources: Resources
  runtime: string
  timeout: number
  successes: number
  drainTimeout: number
  /** The longest that the app's own server takes to stop. */
  stopTimeout: number
  retain: number
}

export function planFor(config: ResolvedConfig): Plan {
  const deploy = config.deploy
  const service = config.service?.name
  if (!deploy || !service) throw new Error('Enable deploy on a named app first')
  const { runtime } = config.backend
  const target = deploy.target
  if (!target || !/^\w[\w-]*$/.test(target))
    throw new Error(`services.${service}.deploy.target needs an operator profile name`)
  const state = deploy.state ?? d.DEPLOY_STATE
  const workers = config.resources?.workers ?? config.server.workers
  if (state === 'transfer' && workers !== 1)
    throw new Error(`${service}: transfer requires one state owner, set resources.workers to 1`)
  const inMemory =
    (config.app.jobs?.driver ?? d.JOBS_DRIVER) === 'memory' &&
    !ownDrivers(config.hooksFile)('queue')
  if (inMemory && jobFiles(config).length)
    throw new Error(`${service}: use a durable queue before switching releases`)
  const stopTimeout = config.server.shutdown?.timeout ?? d.SHUTDOWN_TIMEOUT
  return {
    version: 1,
    ...(deploy.peers ? { peers: true } : {}),
    ...(deploy.proxy ? { proxy: proxyOptions(deploy.proxy) } : {}),
    service,
    target,
    state,
    isolation: deploy.isolation ?? d.DEPLOY_ISOLATION,
    resources: config.resources ?? {},
    runtime: isNative(runtime) ? runtime : (config.adapter?.name ?? 'ts'),
    timeout: deploy.readiness?.timeout ?? d.DEPLOY_READINESS,
    successes: deploy.readiness?.successes ?? d.DEPLOY_SUCCESSES,
    drainTimeout: deploy.drainTimeout ?? stopTimeout,
    stopTimeout,
    retain: deploy.retain ?? d.DEPLOY_RETAIN,
  }
}

export interface Change extends Plan {
  id: string
  generation: number
  from: Slot
  to: Slot
  revision: string
  previous: string
  digest: string
}
export type Control = (phase: Action, request: Change) => Promise<Record<string, unknown>>
export interface Journal {
  change: Change
  steps: { phase: Action; time: string }[]
  status: 'pending' | 'live' | 'aborted' | 'incomplete'
  failed?: Action
  pending?: { requests: number; jobs: number; transfers: number }
  /** Connections to the previous release that the proxy closed when their time was up. */
  closed?: number
}
export function remainingDrain(change: Change, started: number) {
  const drainTimeout = Math.ceil(change.drainTimeout - (performance.now() - started))
  // The built-in proxy closes what is left then.
  if (drainTimeout <= 0 && !change.proxy)
    throw new Error('Drain deadline exceeded. Inspect the previous owner before recovery.')
  return { ...change, drainTimeout: Math.max(0, drainTimeout) }
}
export type RecordStep = (journal: Journal) => void

export function revision(value: unknown): string {
  if (typeof value !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value))
    throw new Error('Expected an immutable full Git revision')
  return value
}

export function nextChange(
  plan: Plan,
  active: Slot,
  previous: string,
  generation: number,
  release: string,
): Change {
  if (!Number.isSafeInteger(generation) || generation < 0 || generation >= Number.MAX_SAFE_INTEGER)
    throw new Error('Invalid ownership generation')
  if (release === previous) throw new Error('Release is already active')
  return {
    ...plan,
    id: randomUUID(),
    from: active,
    to: active === 'blue' ? 'green' : 'blue',
    revision: revision(release),
    previous: revision(previous),
    generation: generation + 1,
    digest: '',
  }
}

function validateRelease(change: Change, reply: Record<string, unknown>) {
  if (
    reply.revision !== change.revision ||
    typeof reply.digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(reply.digest) ||
    reply.provenance !== true ||
    reply.compatible !== true ||
    reply.capacity !== true ||
    reply.standby !== true
  )
    throw new Error(
      'Release identity, standby support, compatibility or overlap capacity unverified',
    )
  change.digest = reply.digest
}

async function ready(change: Change, call: (a: Action) => Promise<Record<string, unknown>>) {
  const deadline = performance.now() + change.timeout
  let consecutive = 0
  while (performance.now() < deadline) {
    const reply = await call('probe')
    if (
      reply.revision === change.revision &&
      reply.ready === true &&
      reply.backend === true &&
      reply.workers === true
    )
      consecutive++
    else consecutive = 0
    if (consecutive === change.successes && performance.now() <= deadline) return
    await delay(Math.min(250, Math.max(0, deadline - performance.now())))
  }
  throw new Error('Candidate readiness deadline exceeded')
}

async function prepare(change: Change, call: (a: Action) => Promise<Record<string, unknown>>) {
  validateRelease(change, await call('check'))
  await call('stage')
  if (change.isolation !== 'standard') {
    const proof = await call('attest')
    if (
      proof.verified !== true ||
      proof.isolation !== change.isolation ||
      proof.digest !== change.digest ||
      proof.nonce !== change.id
    )
      throw new Error('Unverified confidential workload')
  }
  await call('warm')
  await ready(change, call)
  if (change.peers) await call('prepare')
  if (change.state === 'transfer') await call('sync')
  const fence = await call('freeze')
  if (fence.generation !== change.generation || fence.fenced !== true)
    throw new Error('Previous owner is not fenced')
  if (change.state === 'transfer') {
    const seal = await call('seal')
    if (
      !Number.isSafeInteger(fence.sequence) ||
      Number(fence.sequence) < 0 ||
      seal.sequence !== fence.sequence ||
      seal.validated !== true ||
      seal.durable !== true
    )
      throw new Error('State checkpoint was not verified')
  }
  if (change.peers) await call('armed')
}

async function finish(change: Change, call: (a: Action) => Promise<Record<string, unknown>>) {
  const active = await call('activate')
  if (active.generation !== change.generation || active.owner !== change.to)
    throw new Error('Ownership was not confirmed')
  if (change.peers) await call('retire')
  const health = await call('verify')
  if (health.revision !== change.revision || health.healthy !== true)
    throw new Error('Live release did not pass verification')
  const done = await call('drain')
  if (done.idle !== true) throw new Error('Previous release still has active work')
  return done
}

/** Every mutation is journaled first. The target must deduplicate each (id, phase). */
export async function switchRelease(
  journal: Journal,
  driver: Control,
  save: RecordStep,
  recover = false,
): Promise<void> {
  const change = journal.change
  let phase: Action = 'inspect'
  const call = async (step: Action) => {
    phase = step
    if (journal.steps.at(-1)?.phase !== step) {
      journal.steps.push({ phase: step, time: new Date().toISOString() })
      save(journal)
    }
    return driver(step, change)
  }
  const route = async () => {
    const reply = parseRoute(await driver('route', change))
    checkRoute(reply, change)
    return reply.slot
  }
  const attempted = (step: Action) => journal.steps.some((s) => s.phase === step)
  try {
    if (recover) {
      if ((await route()) === change.from) {
        if (attempted('activate'))
          throw new Error(
            'Routing changed after ownership was attempted. Reconcile the live owner first.',
          )
        if (attempted('stage')) await call('abort')
        journal.status = 'aborted'
        save(journal)
        return
      }
      if (!attempted('promote') || attempted('abort'))
        throw new Error('Unexpected live candidate. Reconcile the route and ownership first.')
    } else {
      if ((await route()) !== change.from)
        throw new Error('Current route disagrees with deployment state')
      await prepare(change, call)
      await call('promote')
      if ((await route()) !== change.to) throw new Error('Proxy did not confirm the switch')
    }
    const { closed } = await finish(change, call)
    if (typeof closed === 'number' && closed > 0) journal.closed = closed
    journal.status = 'live'
    delete journal.failed
    save(journal)
  } catch (error) {
    journal.failed = phase
    journal.status = 'incomplete'
    save(journal)
    // A lost reply can occur after a successful switch. Never tear down an uncertain owner.
    if (!recover && !attempted('activate') && (await route()) === change.from) {
      if (attempted('stage')) await call('abort')
      journal.status = 'aborted'
      save(journal)
    }
    throw error
  }
}
