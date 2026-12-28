/** What only real Node shows of its server: `bun test` runs `node:http` as Bun has it. */
import { expect, test } from 'bun:test'
import { join } from 'node:path'

const inNode = async (file: string): Promise<void> => {
  const built = await Bun.build({
    target: 'node',
    entrypoints: [join(import.meta.dir, file)],
  })
  const [bundle] = built.outputs
  if (!bundle || !built.success) throw new Error(built.logs.join('\n'))
  const command = [Bun.which('node') ?? 'node', '--expose-gc', '--input-type=module']
  const node = Bun.spawn(command, {
    stdin: bundle,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000,
  })
  const said = await new Response(node.stderr).text()
  expect(await node.exited, said).toBe(0)
}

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
  'a response of a text and the address of a request are what those of Node are',
  () => inNode('web-objects-node.ts'),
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
