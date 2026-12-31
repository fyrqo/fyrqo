import { expect, test } from 'bun:test'
import { oldForServer } from '../../src/cli/duo-compiler.ts'

test('a server is not made by a Duoryn without answers that another process gives', () => {
  for (const said of ['duoryn 0.13.0 (portable, WebAssembly)', 'duoryn 0.9.0', 'duoryn 0.19.0'])
    expect(oldForServer(said)).toContain('needs Duoryn 0.20.0 or newer')
  for (const said of [
    'duoryn 0.20.0 (portable, WebAssembly)',
    'duoryn 0.20.1',
    'duoryn 1.0.0',
    '?',
  ])
    expect(oldForServer(said)).toBeUndefined()
})
