import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('real Node HTTP/2 sends gRPC DATA followed by status trailers or a trailers-only error', async () => {
  const built = await Bun.build({
    target: 'node',
    entrypoints: [join(import.meta.dir, 'rpc-node.ts')],
  })
  const [bundle] = built.outputs
  if (!bundle || !built.success) throw new Error(built.logs.join('\n'))
  const result = Bun.spawnSync([Bun.which('node') ?? 'node', '--input-type=module'], {
    stdin: Buffer.from(await bundle.arrayBuffer()),
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 3500,
  })
  expect(result.exitCode, result.stderr.toString()).toBe(0)
})
