/**
 * What names an operation of another app (RFC 0055): its API (`Services['api']`, `Clients['billing']`), a route of it
 * and a method. Each part limits the next, so TypeScript marks the one that is wrong and lists the right ones.
 */

/** The methods an endpoint answers. */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** The routes of an API. A route id, a contract and a handler have none. */
export type RouteOf<E> = keyof E & `/${string}`

/** The methods that route `A` of the API `E` answers. */
export type MethodOf<E, A> = A extends keyof E ? Uppercase<keyof E[A] & string> & HttpMethod : never

/** The routes of the API `E`. Without a method `M` after it, those that answer `D`, which is then meant. */
export type RouteWith<E, M, D extends HttpMethod = 'GET'> = [M] extends [never]
  ? { [R in RouteOf<E>]: D extends MethodOf<E, R> ? R : never }[RouteOf<E>]
  : RouteOf<E>
