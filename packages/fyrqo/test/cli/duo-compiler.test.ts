import { expect, test } from 'bun:test'
import { oldForServer } from '../../src/cli/duo-compiler.ts'

test('a server is not made by a Duoryn in which long calculations hold up all others', () => {
  for (const said of ['duoryn 0.13.0 (portable, WebAssembly)', 'duoryn 0.9.0', 'duoryn 0.15.0'])
    expect(oldForServer(said)).toContain('needs Duoryn 0.16.0 or newer')
  for (const said of [
    'duoryn 0.16.0 (portable, WebAssembly)',
    'duoryn 0.16.1',
    'duoryn 1.0.0',
    '?',
  ])
    expect(oldForServer(said)).toBeUndefined()
})
