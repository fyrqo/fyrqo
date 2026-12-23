import { expect, test } from 'bun:test'
import {
  checkWorkerConfig,
  scanWorker,
  workerEntry,
} from '../../../src/adapters/cloudflare/worker.ts'
import { workerShim } from '../../../src/cli/rust-worker.ts'

test('scanWorker: classes by name, the four handlers, types ignored', () => {
  expect(
    scanWorker(`
import { DurableObject, WorkflowEntrypoint } from 'cloudflare:workers'
export class Counter extends DurableObject {}
export class Import extends WorkflowEntrypoint {}
export const Room = class extends DurableObject {}
class Local {}
export { Local, Local as Renamed }
export { Remote } from './remote.ts'
export async function queue(batch) {}
export const scheduled = async () => {}
export function email() {}
export const tail = function () {}
export type Job = { id: number }
export interface Shape {}
export const helper = 1
`),
  ).toEqual({
    classes: ['Counter', 'Import', 'Local', 'Remote', 'Renamed', 'Room'],
    handlers: ['email', 'queue', 'scheduled', 'tail'],
  })
  expect(scanWorker('export {}')).toEqual({ classes: [], handlers: [] })
})

test.each([
  ['export default { fetch() {} }', 'no default export'],
  ['export function fetch() {}', "`fetch` is Fyrqo's"],
  ['export const queue = 5', '`queue` must be a function'],
  ["export * from './x'", '`export *` hides which classes'],
  ['export class {', 'src/worker.ts: '],
])('scanWorker refuses %p', (source, message) => {
  expect(() => scanWorker(source)).toThrow(message)
})

test('the Worker entry: fetch, the handlers, the classes and the data options (snapshot)', () => {
  const entry = workerEntry('/app/src/worker.ts', {
    classes: ['Counter', 'Import'],
    handlers: ['queue', 'scheduled'],
  }).replace(/"[^"]*runtime\.ts"/, '"<runtime>"')
  expect(entry).toMatchSnapshot()
  expect(workerEntry(undefined, { classes: [], handlers: [] })).not.toContain('user')
})

test.each([
  ['the TypeScript Worker', workerEntry(undefined, { classes: [], handlers: [] }), 'handler'],
  ['the Rust Worker', workerShim([], { classes: [], handlers: [] }), 'imports.fetch'],
])('%s finishes a request whose visitor left', async (_, entry, answers) => {
  // The object of `export default`, with the app's own `fetch` in its place.
  const body = entry.slice(entry.indexOf('export default ') + 'export default '.length)
  const worker = new Function('answer', `return ${body.replace(`${answers}(`, 'answer(')}`)
  const kept: Promise<unknown>[] = []
  const ctx = { waitUntil: (work: Promise<unknown>) => kept.push(work) }
  const done = Promise.withResolvers<string>()
  const answer = worker(() => done.promise).fetch({}, {}, ctx)
  expect(await Promise.race([kept[0], Bun.sleep(5).then(() => 'goes on')])).toBe('goes on')
  done.resolve('answer')
  expect(await answer).toBe('answer')
  expect(await kept[0]).toBeUndefined()
  // An error is the request's, once.
  await expect(worker(() => Promise.reject(new Error('down'))).fetch({}, {}, ctx)).rejects.toThrow(
    'down',
  )
  expect(await kept[1]).toBeUndefined()
})

test('checkWorkerConfig: classes, crons and queue consumers need src/worker.ts exports', () => {
  const exports = { classes: ['Counter'], handlers: ['queue' as const] }
  expect(() =>
    checkWorkerConfig(
      {
        durable_objects: {
          bindings: [
            { name: 'C', class_name: 'Counter' },
            { name: 'R', class_name: 'Room', script_name: 'elsewhere' },
            { name: 'CH', class_name: 'FyrqoChannels' },
          ],
        },
        queues: { consumers: [{ queue: 'jobs' }] },
      },
      exports,
    ),
  ).not.toThrow()
  expect(() =>
    checkWorkerConfig(
      { durable_objects: { bindings: [{ name: 'R', class_name: 'Room' }] } },
      exports,
      'wrangler.jsonc',
    ),
  ).toThrow(
    'wrangler.jsonc: durable_objects binding "R" uses class Room, which src/worker.ts does not export',
  )
  expect(() =>
    checkWorkerConfig(
      { workflows: [{ name: 'imp', binding: 'IMP', class_name: 'Import' }] },
      exports,
    ),
  ).toThrow('workflow "imp" uses class Import')
  expect(() => checkWorkerConfig({ triggers: { crons: ['0 3 * * *'] } }, exports)).toThrow(
    'no `scheduled` export',
  )
  expect(() =>
    checkWorkerConfig(
      { queues: { consumers: [{ queue: 'jobs' }] } },
      { classes: [], handlers: [] },
    ),
  ).toThrow('no `queue` export')
  // The adapter's `worker` option moves the file: messages name the one in use.
  expect(() =>
    checkWorkerConfig(
      { triggers: { crons: ['0 3 * * *'] } },
      exports,
      'wrangler.jsonc',
      'src/cf/entry.ts',
    ),
  ).toThrow('wrangler.jsonc: triggers.crons is set, but src/cf/entry.ts has no `scheduled` export')
})
