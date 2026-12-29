/** End-to-end: a server in Duoryn with the app's JavaScript in Bun beside it (`fixtures/duoryn-suite.ts`). */
import { join } from 'node:path'
import { PAGE_CASES, PAGE_FILES, PAGES, PAGES_THAT_STAY } from './fixtures/duoryn-pages.ts'
import { duorynSuite } from './fixtures/duoryn-suite.ts'

duorynSuite(
  {
    here: true,
    alone: 'ts',
    files: PAGE_FILES,
    pages: PAGES,
    stays: PAGES_THAT_STAY,
    config: '',
    lost: 502,
    cases: PAGE_CASES,
    start: (build) => [process.execPath, join(build, 'index.js')],
    program: 'app',
  },
  'a server in Duoryn with its JavaScript beside it',
)
