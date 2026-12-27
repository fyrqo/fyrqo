/**
 * The error of who asks for the address of a client that has left. No server can tell it any more, and nothing that goes
 * by it (a limit, a log) may run for nobody.
 */
import { LEFT_KEY } from './keys-server.ts'

/** The error to throw in place of the address. */
export const clientLeftError = (): Error =>
  Object.assign(new Error('The client has closed the connection'), {
    name: 'AbortError',
    [LEFT_KEY]: true,
  })

/** Whether `error` is one of those. */
export const isLeft = (error: unknown): boolean => error instanceof Error && LEFT_KEY in error
