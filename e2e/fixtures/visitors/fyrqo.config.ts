import { defineConfig } from 'fyrqo/config'
import { health, metrics, profile, sessions } from 'fyrqo/plugins'

export default defineConfig({
  // A cookie picks the language: visitors of every language ask for the same addresses.
  i18n: { source: 'en', locales: ['en', 'es', 'ar'], routing: 'none' },
  // What the test reads afterwards: requests still running, and the memory in use to the byte, on both runtimes.
  plugins: [sessions(), health(), metrics(), profile({ heap: true })],
  realtime: { transports: ['sse'] },
  backend: { runtime: 'rust' },
})
