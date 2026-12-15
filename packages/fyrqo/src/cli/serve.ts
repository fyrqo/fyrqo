/**
 * `fyrqo/serve`: launches a built service (RFC 0031 §3) from the app's own code, as `fyrqo start <name>` does:
 * `await start('billing')` serves `dist/billing/` with the server options its build wrote, on the TypeScript server
 * (Bun, Node or Deno) or its Rust binary. Deploy-time flags and `PORT` / `HOST` win over the config.
 */
export type { Running } from '#serve'
export { type StartOptions, start } from './run-build.ts'
