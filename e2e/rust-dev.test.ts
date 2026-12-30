/** `fyrqo dev --runtime rust` (RFC 0049). Skipped without cargo. */
import { describe } from 'bun:test'
import { devTests } from './fixtures/dev-runtime.ts'
import { hasRust } from './fixtures/duoryn-both.ts'

describe.skipIf(!hasRust)('development on Rust', () => devTests('rust', 280))
