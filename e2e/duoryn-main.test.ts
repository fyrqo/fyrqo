/** End-to-end: a server in Duoryn with the app's JavaScript in Bun beside it (`fixtures/duoryn-suite.ts`). */
import { join } from 'node:path'
import { duorynSuite } from './fixtures/duoryn-suite.ts'

duorynSuite(
  {
    here: true,
    alone: 'ts',
    files: {},
    config: '',
    lost: 502,
    cases: [],
    start: (build) => [process.execPath, join(build, 'index.js')],
    program: 'app',
  },
  'a server in Duoryn with its JavaScript beside it',
)
