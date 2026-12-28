/**
 * The `Request` of the Node host, whose `signal` aborts when the visitor leaves.
 *
 * `new Request(url, { signal })` makes a controller of its own that follows the given signal. Node keeps the two together
 * with a weak reference and a finalizer, and its quick garbage collection takes no object that has one: each request stayed
 * in memory until the next full collection. That took a third of the server's time, and stopped it for 15 ms again and
 * again. Here the request gets the visitor's own controller in place of the one it would make.
 */

type Make = (url: string, init: RequestInit, visitor: AbortController) => Request

let given: AbortController | undefined
/**
 * With `new`, a function gives the object that it returns. One for all requests: a function that is made for one of them
 * and called with `new` stays in memory as long as the signal would.
 */
function Given(): AbortController | undefined {
  return given
}

/** What `make` makes, with `controller` where Node would make one. */
function using<T>(controller: AbortController, make: () => T): T {
  const { AbortController: before } = globalThis
  given = controller
  Object.assign(globalThis, { AbortController: Given })
  try {
    return make()
  } finally {
    Object.assign(globalThis, { AbortController: before })
    given = undefined
  }
}

class VisitorRequest extends Request {
  /** Node's own copy would not hear that the visitor has left. */
  override clone(): Request {
    const controller = new AbortController()
    const { signal } = this
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
    return Object.setPrototypeOf(
      using(controller, () => super.clone()),
      VisitorRequest.prototype,
    )
  }
}
// An app sees the class that it knows.
Reflect.deleteProperty(VisitorRequest.prototype, 'constructor')

const own: Make = (url, init, visitor) => using(visitor, () => new VisitorRequest(url, init))
const usual: Make = (url, init, { signal }) => new Request(url, { ...init, signal })

/** Whether the request and its copy have the controllers that they are given: other runtimes make theirs elsewhere. */
function works(): boolean {
  try {
    const visitor = new AbortController()
    const request = own('http://localhost/', {}, visitor)
    const copy = request.clone()
    const followed = [request, copy, copy.clone(), new Request(request)]
    if (request.signal !== visitor.signal || followed.some(({ signal }) => signal.aborted))
      return false
    visitor.abort()
    return followed.every(({ signal }) => signal.aborted)
  } catch {
    return false
  }
}

let make: Make | undefined

/** A request that `visitor` aborts, and with it each copy and each `fetch` of it. */
export const visitorRequest: Make = (url, init, visitor) => {
  make ??= works() ? own : usual
  return make(url, init, visitor)
}
