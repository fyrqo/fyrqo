import { percentage, reserveFor, type Spec } from '#config'
import type { ServerOptions } from './config.ts'

type Percentage = `${number}%`
type Size = `${number}${'B' | 'KB' | 'MB' | 'GB' | 'TB' | 'KiB' | 'MiB' | 'GiB' | 'TiB'}`
type Capacity = Size | Percentage | 'full'

/** Caps apply to the whole service. Usage is a target within that allocation. */
export interface Resources {
  usage?: Percentage | 'full' | 'inherit'
  cpu?: number | Percentage | 'full'
  cpuSet?: string
  memory?: Capacity
  disk?: Capacity
  swap?: Size | 'off' | 'full'
  workers?: 'auto' | number
  buildJobs?: number
  tasks?: number
  readRate?: `${Size}/s`
  writeRate?: `${Size}/s`
  readIops?: number
  writeIops?: number
  ingressRate?: `${Size}/s`
  egressRate?: `${Size}/s`
}

export type ProxyEndpoint = number | { host?: string; port: number }
export interface ServiceProxy {
  listen?: ProxyEndpoint
  blue?: ProxyEndpoint
  green?: ProxyEndpoint
  maxConnections?: number
  connectTimeout?: number
  idleTimeout?: number
}

/** The target is an operator-provided profile, never a command or a credential. */
export interface Deployment {
  strategy?: 'blue-green'
  target?: string
  proxy?: ServiceProxy | false
  peers?: boolean
  isolation?: 'standard' | 'sev-snp' | 'confidential-container'
  state?: 'stateless' | 'shared' | 'transfer'
  retain?: number
  drainTimeout?: number
  readiness?: { timeout?: number; successes?: number }
}

const positive: Spec = { type: 'number', integer: true, min: 1 }
const amount: Spec = {
  type: 'string',
  doc: 'A byte size, percentage of the enclosing allocation or full.',
}
export const resourceSpec: Spec = {
  type: 'object',
  doc: 'Optional budgets for this app. Unset options inherit the enclosing allocation.',
  keys: {
    usage: {
      type: 'string',
      doc: 'Target utilization within the allocation, e.g. 90%, full or inherit.',
    },
    cpu: {
      type: 'union',
      of: [{ type: 'number' }, { type: 'string' }],
      doc: 'Cores (including fractions), percentage or full.',
    },
    cpuSet: { type: 'string', doc: 'Logical CPU ids, e.g. 0,2-3.' },
    memory: amount,
    disk: amount,
    swap: { type: 'string', doc: 'Size, off or full.' },
    workers: {
      type: 'union',
      of: [positive, { type: 'enum', values: ['auto'] }],
      doc: 'Server processes on TypeScript or threads on Rust.',
    },
    buildJobs: { ...positive, doc: 'Maximum parallel jobs for each build pool.' },
    tasks: { ...positive, doc: 'OS task ceiling, including threads.' },
    readRate: { type: 'string', doc: 'Device reads per second, e.g. 10MiB/s.' },
    writeRate: { type: 'string', doc: 'Device writes per second.' },
    readIops: { ...positive, doc: 'Device read operations per second.' },
    writeIops: { ...positive, doc: 'Device write operations per second.' },
    ingressRate: { type: 'string', doc: 'Inbound bytes per second on a capable target.' },
    egressRate: { type: 'string', doc: 'Outbound bytes per second on a capable target.' },
  },
}
const fields = [
  'usage',
  'cpu',
  'cpuSet',
  'memory',
  'disk',
  'swap',
  'workers',
  'buildJobs',
  'tasks',
  'readRate',
  'writeRate',
  'readIops',
  'writeIops',
  'ingressRate',
  'egressRate',
] satisfies (keyof Resources)[]
const spelling = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
export const resourceFlags = fields.map((key) => `--${spelling(key)}`)

export function bytes(input: string, rate = false): number {
  const match = /^(\d+(?:\.\d+)?)([KMGT]?)(i?)B(\/s)?$/.exec(input)
  if (!match || Boolean(match[4]) !== rate || (match[3] && !match[2]))
    throw new Error(rate ? 'expected a rate such as 10MiB/s' : 'expected a size such as 512MiB')
  const n = Number(match[1]) * (match[3] ? 1024 : 1000) ** ' KMGT'.indexOf(match[2] || ' ')
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('expected a positive safe byte count')
  return n
}

function check(key: keyof Resources, value: string | number) {
  const s = String(value)
  if (key === 'usage') return s === 'inherit' || s === 'full' || percentage(s)
  if (key === 'cpuSet') {
    if (
      !s.split(',').every((range) => {
        const [from, to = from] = range.split('-').map(Number)
        return (
          /^\d+(-\d+)?$/.test(range) &&
          from !== undefined &&
          to !== undefined &&
          Number.isSafeInteger(to) &&
          from <= to
        )
      })
    )
      throw new Error('expected CPU ids such as 0,2-3')
    return
  }
  if (key === 'cpu' || key === 'memory' || key === 'disk' || key === 'swap') {
    if (s === 'full' || (key === 'swap' && s === 'off')) return
    if (key !== 'swap' && s.endsWith('%')) return percentage(s)
    if (key !== 'cpu') return bytes(s)
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value <= 0 ||
      value > Number.MAX_SAFE_INTEGER
    )
      throw new Error('expected positive cores or a percentage')
    return
  }
  if (key.endsWith('Rate')) return bytes(s, true)
  if (key === 'workers' && s === 'auto') return
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new Error('expected a positive whole number')
}

/** Parse using the same grammar for flags and environment variables. Never change process.env. */
export function resourceArgs(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
  service?: string,
): Resources {
  const result: Resources = {}
  for (const [i, key] of fields.entries()) {
    const flag = resourceFlags[i]
    if (!flag) continue
    const suffix = spelling(key).replaceAll('-', '_').toUpperCase()
    let raw =
      (service ? env[`FYRQO_SERVICE_${service}_${suffix}`] : undefined) ??
      env[`FYRQO_RESOURCE_${suffix}`]
    for (const [j, arg] of args.entries()) {
      if (arg === flag) raw = args[j + 1] ?? ''
      else if (arg.startsWith(`${flag}=`)) raw = arg.slice(flag.length + 1)
    }
    if (raw === undefined) continue
    const value = key !== 'cpuSet' && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw
    try {
      check(key, value)
    } catch (e) {
      throw new Error(`${flag}: ${e instanceof Error ? e.message : String(e)}`)
    }
    Object.assign(result, { [key]: value })
  }
  return result
}

export function resolveResources(resources: Resources, server: ServerOptions) {
  for (const key of fields) {
    const value = resources[key]
    if (value === undefined) continue
    try {
      check(key, value)
    } catch (e) {
      throw new Error(`resources.${key}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const reserve = resources.usage ? reserveFor(resources.usage) : undefined
  return {
    ...server,
    ...(resources.workers === undefined ? {} : { workers: resources.workers }),
    ...(reserve === undefined ? {} : { reserve }),
  }
}
