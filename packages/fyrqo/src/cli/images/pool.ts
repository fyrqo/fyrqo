/** A pool of encoder workers (`images.jobs` of them at most), started on first use. */
import { IMAGE_WORKER_BYTES } from '#config/defaults/media'
import type { DecodeFormat, EncodeFormat, EncodeSettings } from './codecs.ts'

/** One source, decoded once, written at several widths and formats. */
export interface EncodeTask {
  /** The app's root: the worker loads the codecs from there. */
  root: string
  file: string
  decode: DecodeFormat
  orientation: number
  settings: EncodeSettings
  outputs: { format: EncodeFormat; width: number; height: number; file: string }[]
  /** What a worker takes for it, in bytes. */
  memory: number
}

type Reply = { ok: true } | { ok: false; error: string }

interface Waiting {
  task: EncodeTask
  done: () => void
  failed: (error: unknown) => void
}

/** WebAssembly memory only grows. A worker that needed more than this ends after its task and gives it back. */
const KEPT = 3 * IMAGE_WORKER_BYTES

export class EncoderPool {
  private idle: Worker[] = []
  private waiting: Waiting[] = []
  private running = 0
  /** The memory of the running tasks. */
  private taken = 0
  private most = Number.POSITIVE_INFINITY

  constructor(private readonly size: number) {}

  /** How much memory is free for all tasks. What was free before the running ones began still counts. */
  limit(free: number): void {
    this.most = this.running > 0 ? Math.max(this.most, free) : free
  }

  /** Runs one task, as soon as a worker and the memory for it are free. */
  run(task: EncodeTask): Promise<void> {
    return new Promise((done, failed) => {
      this.waiting.push({ task, done, failed })
      this.next()
    })
  }

  /** Starts every task that fits, and one that does not when no other runs. */
  private next(): void {
    for (;;) {
      const at = this.waiting.findIndex(
        ({ task: { memory } }) =>
          this.running === 0 || (this.running < this.size && this.taken + memory <= this.most),
      )
      const [job] = at < 0 ? [] : this.waiting.splice(at, 1)
      if (!job) return
      this.encode(job.task).then(job.done, job.failed)
    }
  }

  private worker(): Worker {
    const idle = this.idle.pop()
    if (idle) return idle
    const worker = new Worker(new URL('./worker.ts', import.meta.url).href)
    // A dev server or a build must be able to exit while workers wait.
    ;(worker as Worker & { unref?: () => void }).unref?.()
    return worker
  }

  private async encode(task: EncodeTask): Promise<void> {
    this.running++
    this.taken += task.memory
    const worker = this.worker()
    let crashed = false
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        worker.onmessage = (e: MessageEvent<Reply>) => resolve(e.data)
        worker.onerror = (e) => {
          crashed = true
          reject(new Error(`[fyrqo] encoding ${task.file} failed: ${e.message}`))
        }
        worker.postMessage(task)
      })
      if (!reply.ok) throw new Error(`[fyrqo] encoding ${task.file} failed: ${reply.error}`)
    } finally {
      // A worker that crashed (out of memory, a codec abort) is replaced, not reused.
      if (crashed || task.memory > KEPT) worker.terminate()
      else this.idle.push(worker)
      this.running--
      this.taken -= task.memory
      this.next()
    }
  }

  /** Stops every worker, and begins no other task. */
  close(): void {
    this.waiting = []
    for (const w of this.idle) w.terminate()
    this.idle = []
  }
}
