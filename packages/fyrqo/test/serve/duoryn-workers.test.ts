import { expect, test } from 'bun:test'
import { frontWaiting, frontWorkers } from '../../src/serve/hosts/duoryn.ts'

test('the processors say how many requests a server in Duoryn computes at once', () => {
  // `crates/fyrqo-server/src/beside/front.rs` has the same. A container may have a part of a processor.
  for (const [cores, workers] of [
    [0.5, 8],
    [1, 8],
    [2, 16],
    [2.5, 20],
    [3, 24],
    [4, 32],
    [16, 128],
    [128, 512],
  ] as const)
    expect(frontWorkers(cores), `${cores}`).toBe(workers)
})

test('the memory says how many requests may wait in a server in Duoryn', () => {
  // `crates/fyrqo-server/src/beside/front.rs` has the same.
  const gb = 2 ** 30
  for (const [memory, waiting] of [
    [0, 256],
    [gb / 8, 256],
    [gb / 2, 994],
    [gb, 1988],
    [2 * gb, 3976],
    [8 * gb, 6371],
  ] as const)
    expect(frontWaiting(memory), `${memory}`).toBe(waiting)
})
