import { isRecord } from '#config/guards'
/**
 * Metadata exchanged by authenticated peers. A null base starts a snapshot. A delta must
 * continue the exact checkpoint already durable in the standby.
 */
export interface DeploymentCheckpoint {
  version: string
  generation: number
  base: number | null
  sequence: number
  bytes: number
}

/** A private staging transaction. Sealing it never enables writes on this instance. */
export interface DeploymentStage {
  write(chunk: Uint8Array): Promise<void>
  seal(): Promise<void>
  abort(): Promise<void>
}

/** Application-provided storage. The transaction must verify generation and base again at seal. */
export interface DeploymentState {
  version: string
  maxBytes: number
  begin(checkpoint: Readonly<DeploymentCheckpoint>): Promise<DeploymentStage>
}

/** Restore one bounded snapshot or delta into standby storage after authenticating the sender. */
export function defineDeploymentState(options: DeploymentState) {
  if (!options.version || !Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1)
    throw new Error('Deployment state needs a version and positive maxBytes')
  return {
    async restore(
      checkpoint: DeploymentCheckpoint,
      body: AsyncIterable<Uint8Array>,
      expected: { generation: number; sequence: number | null },
      signal?: AbortSignal,
    ) {
      const header = Object.freeze({ ...checkpoint })
      const { bytes, generation, base, sequence } = header
      if (
        header.version !== options.version ||
        generation !== expected.generation ||
        base !== expected.sequence ||
        !Number.isSafeInteger(generation) ||
        generation < 1 ||
        !Number.isSafeInteger(sequence) ||
        sequence < 0 ||
        (base !== null && (!Number.isSafeInteger(base) || base < 0 || sequence < base)) ||
        !Number.isSafeInteger(bytes) ||
        bytes < 0 ||
        bytes > options.maxBytes
      )
        throw new Error('Incompatible deployment checkpoint')
      signal?.throwIfAborted()
      const stage = await options.begin(header)
      try {
        let remaining = bytes
        for await (const chunk of body) {
          signal?.throwIfAborted()
          if (!(chunk instanceof Uint8Array) || chunk.byteLength > remaining)
            throw new Error('Deployment checkpoint exceeds declared length')
          remaining -= chunk.byteLength
          await stage.write(chunk)
        }
        signal?.throwIfAborted()
        if (remaining !== 0) throw new Error('Truncated deployment checkpoint')
        await stage.seal()
        return { generation, sequence }
      } catch (error) {
        await stage.abort()
        throw error
      }
    },
  }
}

const phases = [
  'prepare',
  'sync',
  'freeze',
  'seal',
  'armed',
  'activate',
  'retire',
  'drain',
  'abort',
] as const
type Phase = (typeof phases)[number]
type Slot = 'blue' | 'green'

/** An authenticated, retryable notification. Use the id, generation and phase to deduplicate work. */
export interface DeploymentEvent {
  version: 1
  service: string
  id: string
  generation: number
  slot: Slot
  peer: Slot
  role: 'source' | 'candidate'
  phase: Phase
  state: 'shared' | 'stateless' | 'transfer'
  revision: string
  previous: string
}

/** Acknowledgement metadata only. Send application data directly between authenticated peers. */
export interface DeploymentReport {
  ready?: boolean
  sequence?: number
  durable?: boolean
  validated?: boolean
  pending?: { requests: number; jobs: number; transfers: number }
}

function event(value: unknown): value is DeploymentEvent {
  if (!isRecord(value)) return false
  return (
    value.version === 1 &&
    typeof value.service === 'string' &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.generation === 'number' &&
    Number.isSafeInteger(value.generation) &&
    value.generation > 0 &&
    (value.slot === 'blue' || value.slot === 'green') &&
    value.peer === (value.slot === 'blue' ? 'green' : 'blue') &&
    (value.role === 'source' || value.role === 'candidate') &&
    phases.some((phase) => value.phase === phase) &&
    (value.phase === 'prepare' ||
      value.phase === 'sync' ||
      (value.role === 'source'
        ? ['freeze', 'drain', 'retire', 'abort']
        : ['seal', 'activate', 'armed']
      ).some((phase) => phase === value.phase)) &&
    (!['sync', 'seal'].some((phase) => phase === value.phase) || value.state === 'transfer') &&
    (value.state === 'shared' || value.state === 'stateless' || value.state === 'transfer') &&
    typeof value.revision === 'string' &&
    /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value.revision) &&
    typeof value.previous === 'string' &&
    /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value.previous) &&
    value.previous !== value.revision
  )
}

/** Handle private handoff notifications. Mount on a separate authenticated listener, never a public route. */
export function defineDeploymentPeer(options: {
  service: string
  slot: Slot
  authorize(request: Request): boolean | Promise<boolean>
  handle(event: Readonly<DeploymentEvent>, signal: AbortSignal): Promise<DeploymentReport>
}) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/deployment')
      return new Response(null, { status: 404 })
    if (!(await options.authorize(request))) return new Response(null, { status: 403 })
    const size = Number(request.headers.get('content-length'))
    if (
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > 4096 ||
      request.headers.has('transfer-encoding') ||
      request.headers.has('content-encoding')
    )
      return new Response(null, { status: 413 })
    const input: unknown = await request.json().catch(() => null)
    if (!event(input) || input.service !== options.service || input.slot !== options.slot)
      return new Response(null, { status: 409 })
    const { service, id, generation, phase, slot } = input
    try {
      const { ready, sequence, durable, validated, pending } = await options.handle(
        Object.freeze(input),
        request.signal,
      )
      const counts = pending
        ? { requests: pending.requests, jobs: pending.jobs, transfers: pending.transfers }
        : undefined
      return Response.json({
        version: 1,
        ok: true,
        service,
        id,
        generation,
        phase,
        slot,
        ready,
        sequence,
        durable,
        validated,
        pending: counts,
      })
    } catch {
      return new Response(null, { status: 409 })
    }
  }
}
