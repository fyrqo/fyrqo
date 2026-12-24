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
  const sized = new Map<number, Pixels>([[decoded.width, decoded]])
  for (const out of [...task.outputs].sort((a, b) => b.width - a.width)) {
    let image = sized.get(out.width)
    if (!image) {
      // From a picture that is made already when it is twice as wide: it has all that this one can show, and
      // resizing the original again takes the most time and memory of all.
      const wide = [...sized.values()].filter((made) => made.width >= 2 * out.width)
      const from = wide.reduce((a, b) => (b.width < a.width ? b : a), decoded)
      image = await codec.resize(from, out.width, out.height)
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
  // The pixels of a photo are hundreds of megabytes: they go before the next one comes.
  const done = run(event.data).finally(() => Bun.gc(true))
  done.then(
    () => self.postMessage({ ok: true }),
    (e: unknown) =>
      self.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
  )
}
