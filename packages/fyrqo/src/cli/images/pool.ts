/** A pool of encoder workers (`images.jobs` of them), started on first use. */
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
}

type Reply = { ok: true } | { ok: false; error: string }

export class EncoderPool {
  private idle: Worker[] = []
  private started = 0
  private waiting: (() => void)[] = []

  constructor(private size: number) {}

  /** Changes how many workers run at most. Of those that are too many, idle ones end now and busy ones after their task. */
  limit(size: number): void {
    this.size = size
    while (this.started > size && this.idle.length > 0) {
      this.idle.pop()?.terminate()
      this.started--
    }
  }

  private async worker(): Promise<Worker> {
    for (;;) {
      const w = this.idle.pop()
      if (w) return w
      if (this.started < this.size) {
        this.started++
        const worker = new Worker(new URL('./worker.ts', import.meta.url).href)
        // A dev server or a build must be able to exit while workers wait.
        ;(worker as Worker & { unref?: () => void }).unref?.()
        return worker
      }
      await new Promise<void>((resolve) => this.waiting.push(resolve))
    }
  }

  /** Runs one task on a free worker. */
  async run(task: EncodeTask): Promise<void> {
    const worker = await this.worker()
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
      // A worker that crashed (out of memory, a codec abort) is replaced, not reused. One too many ends.
      if (crashed || this.started > this.size) {
        worker.terminate()
        this.started--
      } else this.idle.push(worker)
      this.waiting.shift()?.()
    }
  }

  /** Stops every worker. */
  close(): void {
    for (const w of this.idle) w.terminate()
    this.idle = []
    this.started = 0
  }
}
