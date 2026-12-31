/** Stands in for `hono`: no sample is asked for an answer. */
export class Hono {
  get() {
    return this
  }
  post() {
    return this
  }
  fetch() {
    return new Response(null, { status: 404 })
  }
}
