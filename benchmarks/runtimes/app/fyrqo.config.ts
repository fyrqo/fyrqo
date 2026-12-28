import { denoAdapter } from 'fyrqo/adapters/deno'
import { nodeAdapter } from 'fyrqo/adapters/node'
import { defineConfig } from 'fyrqo/config'

/**
 * The app that `scripts/bench-runtimes.ts` measures, once for each runtime. Everything else is as a new app has it: what
 * the numbers show is Fyrqo without a setting.
 */
export default defineConfig({
  forms: {
    bun: {},
    node: { adapter: nodeAdapter() },
    deno: { adapter: denoAdapter() },
    rust: { runtime: 'rust' },
    duoryn: { runtime: 'duoryn' },
  },
})
