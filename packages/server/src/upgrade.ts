/**
 * A WebSocket upgrade: a 101, with `webSocket` on Workers. It cannot be copied (a 101 must keep its
 * socket and have no body; Workers throw converting one with a body), so it passes through as is.
 */
export function isUpgrade(response: Response): boolean {
  return response.status === 101 || ('webSocket' in response && response.webSocket != null)
}
