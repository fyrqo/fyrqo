import { expect, test } from 'bun:test'
import { frontWorkers } from '../../src/serve/hosts/duoryn.ts'

test('the processors say how many requests a server in Duoryn computes at once', () => {
  // `crates/fyrqo-server/src/beside/front.rs` has the same. A container may have a part of a processor.
  for (const [cores, workers] of [
    [0.5, 32],
    [1, 32],
    [2, 32],
    [2.5, 40],
    [3, 48],
    [4, 64],
    [16, 256],
    [128, 256],
  ] as const)
    expect(frontWorkers(cores), `${cores}`).toBe(workers)
})
