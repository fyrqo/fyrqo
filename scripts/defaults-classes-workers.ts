/** How an app changes the defaults of a server's workers and of its limit (`defaults-classes.ts`). */
import { type DefaultClass, fixed, option } from './defaults-class.ts'

export const WORKERS: Record<string, DefaultClass> = {
  ENV_ASIDE: fixed(
    'Goes from a server to the processes beside its workers, and is read by them alone.',
  ),
  WORKER_ENTRY: option('`cloudflare({ worker })`'),
  WORKER_TELL_TIMEOUT: fixed(
    'Bounds how long `revalidatePath()` waits for a worker that hangs. Workers of one machine answer in milliseconds.',
  ),
  WORKER_STORE_INTERVAL: fixed(
    'Keeps an `app` store that changes at every request from filling the line between the workers. The first change goes at once.',
  ),
  WORKER_CHANGES_INTERVAL: fixed(
    'Keeps stores with a key, of which every request may change another one, from filling that line. What one request changes goes at once.',
  ),
  WORKER_STORE_SIZE: fixed(
    'Keeps large data that every worker loads for itself from going round. `sync: true` on a store sends any size.',
  ),
  WORKER_STORES: fixed(
    'Bounds what each worker remembers of `app` stores that have a key. The one changed longest ago goes first.',
  ),
  ASIDE_LATE: fixed(
    'How late a loop is when the server looks for its reason: `server.aside: false` turns that off.',
  ),
  ASIDE_WATCH: fixed(
    'How long a worker looks for a reason. Longer finds the same routes, for more work per request.',
  ),
  ASIDE_LONG: fixed(
    'What moves a route away from the workers: many times what the way to another process takes.',
  ),
  ASIDE_ANSWERS: fixed(
    'How sure the server is that a route has become quick. One answer may have come from a cache.',
  ),
  ASIDE_HOLD: fixed(
    'How long a trial may have a process for itself: one that waits for data must hold up nobody.',
  ),
  ASIDE_AGAIN: fixed(
    'How long a route that was found quick is left alone: a trial for each late moment would cost more.',
  ),
  ASIDE_IDLE: fixed(
    'When the memory of a process beside the workers is given back. A new one starts when it is needed.',
  ),
  ASIDE_WANT: fixed('How often a worker asks for one more process: a start takes about as long.'),
  ASIDE_PRIORITY: fixed(
    'Small answers come before long calculations, which still get what the others leave.',
  ),
  CAPACITY_LATE: fixed(
    'A part of how `server.reserve` finds the number of requests that run at once: probes give up after a second.',
  ),
  CAPACITY_NEAR: fixed(
    'Follows from `server.reserveInterval`: near the limit a look four times as often lets requests in again soon.',
  ),
  CAPACITY_TURN: fixed(
    'How often a TypeScript server at its limit lets new requests in: the measured balance of delay and throughput.',
  ),
  LOOP_TURN: fixed(
    'How long work that waits for nothing keeps the event loop of a TypeScript server before the others have a turn.',
  ),
}
