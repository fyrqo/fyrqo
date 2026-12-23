const SIGNALS = ['SIGINT', 'SIGTERM'] as const

/**
 * Calls `run` for every SIGINT and SIGTERM this command gets, for as long as it runs. A command in front of a server
 * passes them on and waits for the server's end: ending on a second one itself would leave requests in flight behind
 * (or, as the first process of a container, end them). Returns a remover.
 */
export function onEachSignal(run: (signal: (typeof SIGNALS)[number]) => void): () => void {
  const listeners = SIGNALS.map((signal) => [signal, () => run(signal)] as const)
  for (const [signal, listener] of listeners) process.on(signal, listener)
  return () => {
    for (const [signal, listener] of listeners) process.off(signal, listener)
  }
}
