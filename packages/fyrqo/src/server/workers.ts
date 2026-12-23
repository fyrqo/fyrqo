/**
 * With several workers on one machine (`server.workers`, TypeScript runtime): what the app of one does reaches the
 * others. `revalidatePath()` and `revalidateTag()` drop the copies of all, and `app` stores change in all.
 */
import type { WorkerLine } from '#serve/types'
import { shareStores } from '#store/sync'
import { dropPath, dropTag, tellWorkers } from './cache.ts'

/** Joins the other workers through `line`. The host awaits it before this worker answers its first request. */
export async function joinWorkers(line: WorkerLine): Promise<void> {
  const stores = shareStores((topic, text) => line.tell(topic, text))
  line.hear((topic, text) => {
    if (topic === 'path') return dropPath(text)
    if (topic === 'tag') return dropTag(text)
    if (topic === 'stores') return stores.state()
    return stores.take(topic, text)
  })
  tellWorkers((what, name) => line.tell(what, name))
  // One that is started in place of another begins where the others are.
  stores.begin(await line.ask('stores'))
}
