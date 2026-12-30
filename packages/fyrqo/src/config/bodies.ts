/** Answers whose whole body is known when they are made. */
import { BODY_KEY } from './keys-server.ts'

/** The bodies of buffered responses: what an ETag is computed over. */
export const bodies = {
  get: (response: Whole): Whole[typeof BODY_KEY] => response[BODY_KEY],
  has: (response: Whole): boolean => response[BODY_KEY] !== undefined,
  set(response: Whole, body: string | Uint8Array): void {
    response[BODY_KEY] = body
  },
}
/**
 * On the answer itself: a map beside it would take longer than the rest of what an endpoint's answer passes here, and
 * the garbage collector looks through all of it. A built server has this module twice, in the app and around it.
 */
interface Whole extends Pick<Response, 'headers'> {
  [BODY_KEY]?: string | Uint8Array
}

/** Mark a response as buffered for conditional requests on either runtime. */
export function buffered(body: string | Uint8Array<ArrayBuffer>, init: ResponseInit): Response {
  const response = new Response(body, init)
  bodies.set(response, body)
  return response
}
