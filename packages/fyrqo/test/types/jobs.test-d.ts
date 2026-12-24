// Type tests of `fyrqo/jobs` (RFC 0020, RFC 0023). Type-checked by `bun run typecheck`, never run. No app's jobs
// are declared here (`fyrqo sync` writes `JobRegistry`), so any name sends any payload.
import { expectTypeOf } from 'bun:test'
import {
  type Duration,
  databaseQueue,
  type FailedJob,
  type Job,
  type JobContext,
  type JobInfo,
  type JobName,
  type JobOptions,
  type JobPayload,
  JobPayloadError,
  type JobQueue,
  type JobRecord,
  type JobRegistry,
  type Jobs,
  job,
  type MemoryQueueOptions,
  memoryQueue,
  type QueueCounts,
  type RetryOptions,
  type SendArgs,
  type SendOptions,
  s,
} from 'fyrqo/jobs'
import * as openapi from 'fyrqo/openapi'
import type { RequestContext } from 'fyrqo/router'

// `s` here is `fyrqo/openapi`'s.
expectTypeOf(s).toEqualTypeOf(openapi.s)

// job: the payload's type comes from its schema.
const receipt = job({
  payload: s.object({ orderId: s.string() }),
  retry: { attempts: 5, backoff: 'linear', minDelay: '30s' },
  run: async (ctx, payload) => {
    expectTypeOf(payload).toEqualTypeOf<{ orderId: string }>()
    expectTypeOf(ctx).toEqualTypeOf<JobContext>()
  },
})
expectTypeOf(receipt).toEqualTypeOf<Job<{ orderId: string }>>()
expectTypeOf(job({ run: () => {} })).toEqualTypeOf<Job<undefined>>()
// @ts-expect-error a duration has a unit
job({ timeout: '30 seconds', run: () => {} })
// @ts-expect-error the backoffs are exponential, linear and fixed
job({ retry: { backoff: 'random' }, run: () => {} })
expectTypeOf<Job>().toExtend<JobOptions>()
expectTypeOf<Job['~job']>().toEqualTypeOf<true>()
expectTypeOf<JobOptions>().toEqualTypeOf<{
  retry?: RetryOptions
  timeout?: Duration
  concurrency?: number
  schedule?: string
  timezone?: string
  overlap?: boolean
}>()
expectTypeOf<RetryOptions['backoff']>().toEqualTypeOf<
  'exponential' | 'linear' | 'fixed' | undefined
>()
expectTypeOf<Duration>().toEqualTypeOf<number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`>()
expectTypeOf<'15m'>().toExtend<Duration>()
expectTypeOf<250>().toExtend<Duration>()
// @ts-expect-error weeks are no unit
expectTypeOf<'2w'>().toExtend<Duration>()

// What a run gets.
expectTypeOf<JobContext['job']>().toEqualTypeOf<JobInfo>()
expectTypeOf<JobInfo>().toEqualTypeOf<{
  id: string
  name: string
  attempt: number
  attempts: number
}>()
expectTypeOf<JobContext['signal']>().toEqualTypeOf<AbortSignal>()
expectTypeOf<JobContext['kv']>().toEqualTypeOf<RequestContext['kv']>()

// ctx.jobs: send by name; without declared jobs, any name and payload.
expectTypeOf<keyof JobRegistry>().toBeNever()
expectTypeOf<JobName>().toEqualTypeOf<string>()
expectTypeOf<JobPayload<'any'>>().toBeUnknown()
expectTypeOf<SendArgs<'any'>>().toEqualTypeOf<[payload?: unknown, options?: SendOptions]>()
expectTypeOf<Jobs['send']>().returns.toEqualTypeOf<Promise<string>>()
expectTypeOf<Jobs['failed']>().toEqualTypeOf<(limit?: number) => Promise<FailedJob[]>>()
expectTypeOf<Jobs['retry']>().toEqualTypeOf<(id: string) => Promise<boolean>>()
expectTypeOf<SendOptions>().toEqualTypeOf<{ delay?: Duration; key?: string }>()
expectTypeOf<FailedJob>().toExtend<{ id: string; name: string; error: string; failedAt: number }>()
declare const jobs: Jobs
// @ts-expect-error a delay is a duration
jobs.send('email', {}, { delay: 'soon' })

// Queues: an interface; memory and database drivers.
expectTypeOf(memoryQueue).toEqualTypeOf<(options?: MemoryQueueOptions) => JobQueue>()
expectTypeOf<MemoryQueueOptions>().toEqualTypeOf<{ maxQueued?: number; maxFailed?: number }>()
expectTypeOf(databaseQueue).parameter(0).toEqualTypeOf<RequestContext['db']>()
expectTypeOf(databaseQueue).returns.toEqualTypeOf<JobQueue>()
expectTypeOf<JobQueue['push']>().toEqualTypeOf<(job: JobRecord) => Promise<string>>()
expectTypeOf<NonNullable<JobQueue['counts']>>().returns.toEqualTypeOf<
  Promise<QueueCounts[] | undefined>
>()
expectTypeOf<QueueCounts>().toEqualTypeOf<{ name: string; waiting: number; dead: number }>()
expectTypeOf<JobQueue['claim']>().returns.toEqualTypeOf<Promise<JobRecord[]>>()
expectTypeOf<JobRecord>().toExtend<{
  id: string
  name: string
  attempts: number
  runAt: number
  createdAt: number
}>()
// @ts-expect-error a queue has every method
export const partial: JobQueue = { push: async () => 'id' }

// A payload its schema rejects.
expectTypeOf(JobPayloadError).constructorParameters.toEqualTypeOf<
  [job: string, issues: { path: string; message: string }[]]
>()
expectTypeOf<JobPayloadError['issues']>().toEqualTypeOf<{ path: string; message: string }[]>()
expectTypeOf<JobPayloadError>().toExtend<Error>()
