/**
 * What the server of each runtime is, for code that asks about that and not about one language. Code about Rust itself
 * (cargo, crates, `rust:` functions, the Rust Worker) compares with `'rust'`.
 */
import type { Runtime } from './config.ts'

/** The runtimes, as `--runtime`, `FYRQO_RUNTIME` and the config name them. */
export const RUNTIMES: readonly Runtime[] = ['ts', 'rust', 'duoryn']

/**
 * Whether the server is a program compiled from the app's TypeScript, with no JavaScript engine for the rest. One in
 * Duoryn has Bun beside it, which has the whole app.
 */
const NATIVE: Record<Runtime, boolean> = { ts: false, rust: true, duoryn: false }

export const isNative = (runtime: Runtime): boolean => NATIVE[runtime]
