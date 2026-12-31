/** Stands in for `hono` in the guide's samples: what they use of it. */
interface Context {
  req: { json(): Promise<unknown> }
  json(value: unknown, status?: number): Response
}
type Handler = (c: Context) => Response | Promise<Response>
export class Hono {
  get(path: string, handler: Handler): this
  post(path: string, handler: Handler): this
  fetch(request: Request, env?: unknown): Response | Promise<Response>
}
