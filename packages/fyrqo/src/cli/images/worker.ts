/**
 * An encoder worker: decodes one source, turns it upright, and writes each requested width and
 * format into the cache. Each worker holds its own codecs, so the pool size is the memory knob.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { jsquash, orient, type Pixels } from './codecs.ts'
import type { EncodeTask } from './pool.ts'

declare const self: Worker

async function run(task: EncodeTask): Promise<void> {
  const codec = jsquash(task.root)
  const bytes = await Bun.file(task.file).bytes()
  const decoded = orient(await codec.decode(task.decode, bytes), task.orientation)
  const sized = new Map<number, Pixels>()
  for (const out of task.outputs) {
    let image = sized.get(out.width)
    if (!image) {
      image =
        out.width === decoded.width ? decoded : await codec.resize(decoded, out.width, out.height)
      sized.set(out.width, image)
    }
    const encoded = await codec.encode(out.format, image, task.settings)
    // Written next to its place and renamed, so a cache file is never half written.
    mkdirSync(dirname(out.file), { recursive: true })
    const temp = `${out.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    writeFileSync(temp, encoded)
    renameSync(temp, out.file)
  }
}

self.onmessage = (event: MessageEvent<EncodeTask>) => {
  run(event.data).then(
    () => self.postMessage({ ok: true }),
    (e: unknown) =>
      self.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
  )
}
