/** The objects that the hosts of Node and Deno make in a quicker way than the runtime, in the real runtimes. */
import { describe, test } from 'bun:test'
import { RUNTIMES, runIn } from './processes.ts'

describe.each(['node', 'deno'] as const)('in %s', (runtime) => {
  const here = test.if(RUNTIMES.includes(runtime))
  here(
    'a response of a text is what its own is',
    () => runIn(runtime, 'text-response-run.ts'),
    60_000,
  )
  here('light headers are what its own are', () => runIn(runtime, 'late-headers-run.ts'), 60_000)
})

test.if(RUNTIMES.includes('deno'))(
  'what a request carries across `await` in Deno is gone with the request',
  () => runIn('deno', 'context-deno.ts'),
  60_000,
)
