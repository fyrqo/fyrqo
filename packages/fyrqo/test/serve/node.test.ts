/** What only real Node shows of its server: `bun test` runs `node:http` as Bun has it. */
import { test } from 'bun:test'
import { runIn } from './processes.ts'

const inNode = (file: string): Promise<void> => runIn('node', file)

test(
  'HTTP/2 sends gRPC DATA followed by status trailers or a trailers-only error',
  () => inNode('rpc-node.ts'),
  30_000,
)

test(
  'an answer says its length, a request leaves the memory, a visitor who leaves is heard',
  () => inNode('requests-node.ts'),
  30_000,
)

test(
  'the address of a request is what `URL` makes of it',
  () => inNode('request-address-node.ts'),
  60_000,
)

test(
  'a request is what that of Node is, whatever an app does with it',
  () => inNode('late-request-node.ts'),
  60_000,
)

test(
  'a request that names its host twice, or none that is one, is refused',
  () => inNode('hosts-node.ts'),
  30_000,
)

test(
  'a body comes whole or in pieces, and ends with its visitor or its answer',
  () => inNode('bodies-node.ts'),
  30_000,
)

test(
  'an HTTP/2 upload has as much on its way as the config says',
  () => inNode('uploads-node.ts'),
  30_000,
)
