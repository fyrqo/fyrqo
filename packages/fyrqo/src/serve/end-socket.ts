import type { Socket } from 'node:net'
import { KEEP_ALIVE_TIMEOUT, REQUEST_TIMEOUT } from '#config/defaults'

/**
 * Ends a connection behind the last bytes written to it. Closing a socket with unread input resets it, and the client
 * may lose the answer. So what still comes is read and dropped, until the client ends too, is silent for
 * `KEEP_ALIVE_TIMEOUT`, or takes longer than a request may (`REQUEST_TIMEOUT`).
 */
export function endSocket(socket: Socket): void {
  const late = setTimeout(() => socket.destroy(), REQUEST_TIMEOUT)
  socket.once('close', () => clearTimeout(late))
  socket.setTimeout(KEEP_ALIVE_TIMEOUT * 1000, () => socket.destroy())
  socket.end()
  socket.resume()
}
