import { sameSecret } from '#config/text'

/** Memory readings of the process, in bytes. Which fields a host has depends on its runtime. */
export interface MemoryReading {
  /** Resident set size: what the process holds in RAM. */
  rss?: number
  /** The highest resident set size since the process started. */
  peakRss?: number
  /** The JavaScript heap, used and reserved. */
  heapUsed?: number
  heapTotal?: number
  /** Memory outside the heap held by JavaScript objects (buffers). */
  external?: number
}

/** How a host reads its memory; the server itself stays web-standard. */
export interface Memory {
  read(): MemoryReading
  /** A heap snapshot (`.heapsnapshot` JSON, for Chrome DevTools' Memory panel), when the runtime can take one. */
  snapshot?(): Promise<BodyInit>
}

/** `server.profile` as the server runs it. */
export interface Profile {
  path: string
  /** `FYRQO_PROFILE_TOKEN`, or '' when unset. */
  token: string
  /** Heap snapshots are served: with a token, or in `dev`. */
  heap: boolean
  /** `Server-Timing` is sent: to requests with the token, or in `dev` when none is set. */
  timing: boolean
  /** `profile.slow`: requests slower than this many milliseconds are logged with their phases. */
  slow?: number
}

const noStore = { 'cache-control': 'no-store' }

/**
 * Answers the profile endpoint: the readings as JSON, or with `?heap`, a heap snapshot. 404 for a request without the
 * token when one is set, so the endpoint does not say it is there; heap snapshots hold the heap's contents (secrets
 * included), so outside `dev` they are only served with a token.
 */
export async function profileResponse(
  request: Request,
  url: URL,
  profile: Profile,
  memory: Memory | undefined,
  runtime: string,
): Promise<Response> {
  const auth = request.headers.get('authorization') ?? ''
  if (profile.token && !sameSecret(auth, `Bearer ${profile.token}`))
    return new Response('Not Found', { status: 404 })
  if (url.searchParams.has('heap')) {
    const snapshot = memory?.snapshot
    if (!profile.heap || !snapshot)
      return new Response(
        profile.heap
          ? `Heap snapshots are not available on ${runtime}.`
          : 'Heap snapshots need FYRQO_PROFILE_TOKEN outside dev.',
        { status: 404, headers: noStore },
      )
    return new Response(await snapshot(), {
      headers: {
        ...noStore,
        'content-type': 'application/json',
        'content-disposition': `attachment; filename="fyrqo-${runtime}-${Date.now()}.heapsnapshot"`,
      },
    })
  }
  return Response.json({ runtime, ...memory?.read() }, { headers: noStore })
}
