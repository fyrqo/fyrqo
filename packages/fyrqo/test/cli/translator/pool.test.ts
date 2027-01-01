import { expect, setSystemTime, test } from 'bun:test'
import { TRANSLATOR_WAITING } from '#config/defaults-translator'
import type { EngineTask } from '../../../src/cli/translator/engine.ts'
import { Overloaded, type StartWorker, TranslatorPool } from '../../../src/cli/translator/pool.ts'

/** A pool whose workers answer when `finish` is called: each text in capitals, and `!` with an error. */
function pool(size: number) {
  const workers: { tasks: EngineTask[]; ended: boolean; finish(): void; crash(): void }[] = []
  const start: StartWorker = ({ reply, stopped }) => {
    const worker = {
      tasks: [] as EngineTask[],
      ended: false,
      finish() {
        const task = worker.tasks.at(-1)
        if (!task) throw new Error('This worker has nothing to do')
        const { id, texts } = task
        reply(
          texts.includes('!')
            ? { id, error: 'broken' }
            : { id, texts: texts.map((t) => t.toUpperCase()) },
        )
      },
      crash: () => stopped('A translator stopped (SIGKILL)'),
    }
    workers.push(worker)
    return {
      send: (message) => {
        if ('texts' in message) worker.tasks.push(message)
      },
      end: () => {
        worker.ended = true
      },
    }
  }
  const made = new TranslatorPool(
    {
      way: (from, to) => (to === 'tlh' ? undefined : from === to ? [] : [`${from}-${to}`]),
      files: async () => ({ model: '', shortlist: '', vocabularies: [] }),
    },
    { code: '', wasm: '' },
    size,
    start,
  )
  return { made, workers }
}
const soon = () => Bun.sleep(0)

test('a text is translated once, for all who ask while it is made and after', async () => {
  const { made, workers } = pool(2)
  const all = [made.translate('en', 'de', ['a', 'b', 'a']), made.translate('en', 'de', ['b'])]
  await soon()
  workers[0]?.finish()
  expect(await Promise.all(all)).toEqual([['A', 'B', 'A'], ['B']])
  expect(await made.translate('en', 'de', ['b', 'a'])).toEqual(['B', 'A'])
  expect(workers.map((w) => w.tasks.length)).toEqual([1])
  expect(await made.translate('en', 'en', ['a'])).toEqual(['a'])
  expect(await made.translate('en', 'tlh', ['a'])).toBeUndefined()
})

test('a worker stays with its languages while others wait a moment, and is replaced for a third one', async () => {
  const { made, workers } = pool(1)
  const order: string[] = []
  const all = ['de', 'ta', 'fr', 'de', 'ta', 'fr'].map((to, i) =>
    made.translate('en', to, [`${to}${i}`]).then(() => order.push(to)),
  )
  await soon()
  try {
    for (let i = 0; i < 6; i++) {
      // Its first languages have had their time after the third text.
      if (i === 2) setSystemTime(Date.now() + 5000)
      workers.at(-1)?.finish()
      await soon()
    }
    await Promise.all(all)
  } finally {
    setSystemTime()
  }
  expect(order).toEqual(['de', 'de', 'ta', 'fr', 'fr', 'ta'])
  expect(workers.map((w) => w.ended)).toEqual([true, false])
})

test('a worker that dies costs its own texts', async () => {
  const { made, workers } = pool(1)
  const lost = made.translate('en', 'de', ['a'])
  await soon()
  workers[0]?.crash()
  await expect(lost).rejects.toThrow('SIGKILL')
  const next = made.translate('en', 'de', ['a'])
  await soon()
  workers[1]?.finish()
  expect(await next).toEqual(['A'])
})

test('an error costs its own texts and that worker, not the next ones', async () => {
  const { made, workers } = pool(1)
  const bad = made.translate('en', 'de', ['!'])
  await soon()
  const good = made.translate('en', 'de', ['a'])
  await soon()
  workers[0]?.finish()
  await expect(bad).rejects.toThrow('broken')
  workers[1]?.finish()
  expect(await good).toEqual(['A'])
  expect(workers.map((w) => w.ended)).toEqual([true, false])
})

test('more than can wait is refused, and what was done makes room again', async () => {
  const { made, workers } = pool(1)
  const long = 'x'.repeat(TRANSLATOR_WAITING)
  const first = made.translate('en', 'de', [long])
  await soon()
  await expect(made.translate('en', 'de', ['more'])).rejects.toBeInstanceOf(Overloaded)
  workers[0]?.finish()
  await first
  const next = made.translate('en', 'de', ['more'])
  await soon()
  workers[0]?.finish()
  expect(await next).toEqual(['MORE'])
})
