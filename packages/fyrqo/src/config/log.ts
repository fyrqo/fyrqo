/**
 * One line of the app's log, between Fyrqo's own parts: the server that runs the app writes it (`platform.writeLine`)
 * and counts what it can't write. Hosts without one use the console. `crates/fyrqo/src/log.rs` is the Rust side.
 */

/** A standard stream of the process. */
export type LogStream = 'stdout' | 'stderr'

/** Writes one line; one that can't be written is lost, never thrown. */
export type WriteLine = (line: string, to?: LogStream) => void

/** Writes one structured line of the app's log (an audit event, a job's run), as `console[how]` would. */
export function logLine(
  platform: unknown,
  line: string,
  how: 'log' | 'info' | 'warn' | 'error',
): void {
  if (typeof platform === 'object' && platform !== null && 'writeLine' in platform) {
    const write = platform.writeLine
    if (typeof write === 'function') {
      write(line, how === 'warn' || how === 'error' ? 'stderr' : 'stdout')
      return
    }
  }
  console[how](line)
}
