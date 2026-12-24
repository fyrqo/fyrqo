/**
 * `fyrqo/jobs`: background jobs and schedules (RFC 0023). A module in `src/jobs/` default-exports `job({ … })`;
 * `ctx.jobs.send(name, payload)` queues a run. The queue is an interface: the memory and database drivers are here,
 * and any object with its methods is a driver.
 */
export type {
  Duration,
  FailedJob,
  Job,
  JobContext,
  JobInfo,
  JobName,
  JobOptions,
  JobPayload,
  JobQueue,
  JobRecord,
  JobRegistry,
  Jobs,
  MemoryQueueOptions,
  QueueCounts,
  RetryOptions,
  SendArgs,
  SendOptions,
} from '#jobs'
export { databaseQueue, JobPayloadError, job, memoryQueue } from '#jobs'
export { s } from '#openapi'
