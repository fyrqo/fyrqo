// Runs in real Deno: the storage of its host is what `AsyncLocalStorage` is to the framework, and holds nothing longer.
import assert from 'node:assert/strict'
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks'
import { useDenoContext } from '../../src/serve/hosts/deno-context.ts'
import { asyncContext } from '../../src/server/async-context.ts'

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

// Without the two functions, or with ones that do something else, Deno's own stays.
const none = { getAsyncContext: () => undefined, setAsyncContext: () => {} }
const broken = {
  getAsyncContext: () => undefined,
  setAsyncContext: () => {
    throw new Error('gone')
  },
}
for (const core of [none, broken]) {
  assert.equal(useDenoContext(core), false)
  assert.ok(asyncContext() instanceof AsyncLocalStorage)
}

assert.equal(useDenoContext(), true, 'Deno has the two functions no more: see deno-context.ts')
const [one, two] = [asyncContext<string>(), asyncContext<number>()]
const denos = new AsyncLocalStorage<string>()
assert.ok(one && two && !(one instanceof AsyncLocalStorage))

// Requests that run at once, each through every way that leads to later code.
const work = async (name: string, i: number): Promise<void> => {
  const holds = (): void => {
    assert.equal(one.getStore(), name)
    assert.equal(two.getStore(), i)
    assert.equal(denos.getStore(), name)
  }
  holds()
  await wait(i % 5)
  holds()
  await Promise.all([
    Promise.resolve().then(holds),
    new Promise((r) => queueMicrotask(() => r(holds()))),
  ])
  await new Promise((r) => setTimeout(() => r(holds()), 1))
  const bound = AsyncResource.bind(holds)
  const later = AsyncLocalStorage.snapshot()
  one.run('inner', () => {
    assert.equal(one.getStore(), 'inner')
    assert.equal(two.getStore(), i)
    bound()
    later(holds)
  })
  await assert.rejects(async () => one.run('fails', () => Promise.reject(new Error('x'))))
  assert.throws(() => one.run('fails', () => assert.fail('x')))
  holds()
  one.run(undefined as never, () => assert.equal(one.getStore(), undefined))
}
await Promise.all(
  Array.from({ length: 200 }, (_, i) =>
    denos.run(`r${i}`, () => one.run(`r${i}`, () => two.run(i, (n) => work(`r${n}`, n), i))),
  ),
)
assert.deepEqual(
  [one.getStore(), two.getStore(), denos.getStore()],
  [undefined, undefined, undefined],
)

// What a request held is gone with the next collections of young objects.
const collect = Reflect.get(globalThis, 'gc') as (options: { type: 'minor' }) => void
const requests = asyncContext<object>()
const held: WeakRef<object>[] = []
for (let i = 0; i < 50; i++) {
  const scope = { i }
  held.push(new WeakRef(scope))
  await requests?.run(scope, () => wait(0))
}
for (let i = 0; i < 3; i++) {
  await wait(1)
  collect({ type: 'minor' })
}
await wait(1)
const left = held.filter((ref) => ref.deref()).length
assert.ok(left < 5, `${left} of 50 requests are still there`)
