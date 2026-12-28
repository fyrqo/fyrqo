import { expect, test } from 'bun:test'
import { frontWorkers } from '../../src/serve/hosts/duoryn.ts'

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
