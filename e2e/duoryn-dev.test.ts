/** `fyrqo dev --runtime duoryn` (RFC 0049). Skipped without the compiler (`FYRQO_DUORYN`). */
import { describe } from 'bun:test'
import { thisSystem } from '../packages/fyrqo/src/cli/languages/systems.ts'
import { devTests } from './fixtures/dev-runtime.ts'

const runs = Boolean(process.env.FYRQO_DUORYN) && thisSystem()?.startsWith('linux-x64') === true

describe.skipIf(!runs)('development on Duoryn', () => devTests('duoryn', 60))
