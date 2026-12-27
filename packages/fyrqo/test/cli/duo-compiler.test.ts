import { expect, test } from 'bun:test'
import { oldForServer } from '../../src/cli/duo-compiler.ts'

test('a server is not made by a Duoryn that leaves files open without a word', () => {
  for (const said of ['duoryn 0.10.0 (portable, WebAssembly)', 'duoryn 0.9.0'])
    expect(oldForServer(said)).toContain('Update it to 0.11.1')
  for (const said of [
    'duoryn 0.11.1 (portable, WebAssembly)',
    'duoryn 0.12.0',
    'duoryn 1.0.0',
    '?',
  ])
    expect(oldForServer(said)).toBeUndefined()
})
