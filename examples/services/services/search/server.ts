import { openapi } from 'fyrqo/plugins'
import { defineService } from 'fyrqo/server'
import { stamp } from '../../src/lib/stamp.ts'

/**
 * The search API, built for the Rust runtime (fyrqo.config.ts): its hooks and its plugin run on both runtimes. Its
 * crate (the plugin's Rust half) is `./crate`, from this file as its other folders are.
 */
export default defineService({
  plugins: [stamp({ service: 'search' }), openapi({ info: { title: 'Search', version: '1.0.0' } })],
  backend: { crate: './crate' },
})
