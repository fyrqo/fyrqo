// A port picked at random from a fixed range can be one an outgoing connection holds (Linux hands out 32768-60999),
// and the server then fails to bind: the e2e soak and the parity check both flaked that way in CI. Tests and scripts
// take a port the OS gives (`freePort` in scripts/local-server.ts).
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { Glob } from 'bun'

const root = join(import.meta.dir, '..')
const RANDOM_PORT = /\bport\b[^\n]*Math\.random\(\)/i

test('no test or script picks its port at random', async () => {
  const found: string[] = []
  for (const dir of ['e2e', 'scripts', 'packages/fyrqo/test']) {
    for await (const file of new Glob('**/*.ts').scan({ cwd: join(root, dir) })) {
      if (file.includes('node_modules')) continue
      const text = await Bun.file(join(root, dir, file)).text()
      text.split('\n').forEach((line, i) => {
        if (RANDOM_PORT.test(line)) found.push(`${dir}/${file}:${i + 1}`)
      })
    }
  }
  expect(found).toEqual([])
})
