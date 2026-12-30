/**
 * End-to-end: an endpoint that a browser opens itself, which asks for HTML, in an app with pages at a server in Duoryn. It
 * gets what the app on Bun alone answers, and a page for an error. Skipped without the compiler (`FYRQO_DUORYN`) and where
 * Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const FILES = {
  'src/routes/+error.tsx': `import type { ErrorProps } from 'fyrqo/router'
export default ({ status, message }: ErrorProps) => <h1>{status}: {message}</h1>
`,
  'src/routes/feed.xml/+server.ts': `export const GET = () => new Response('<feed><id>1</id></feed>', { headers: { 'content-type': 'application/xml' } })
`,
  'src/routes/export/[kind]/+server.ts': `import { error, json, redirect, type RequestContext } from 'fyrqo/server'
export const GET = ({ params, cookies, setHeader }: RequestContext<'/export/[kind]'>) => {
  setHeader('x-kind', params.kind)
  if (params.kind === 'csv') return new Response('a,b\\n1,2\\n', { headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="a.csv"' } })
  if (params.kind === 'away') throw redirect('/')
  if (params.kind === 'login') { cookies.set('who', 'ada'); return redirect('/export/csv') }
  if (params.kind === 'none') throw error(404, 'No <such> export')
  if (params.kind === 'late') return error(409, 'Too late')
  if (params.kind === 'broken') throw new Error('secret')
  console.log('exported', params.kind)
  return json({ kind: params.kind })
}
export const DELETE = ({ params }: RequestContext<'/export/[kind]'>) => json({ gone: params.kind })
`,
}
const KINDS = ['csv', 'away', 'login', 'none', 'late', 'broken', 'json', 'a%20b']
const PATHS = ['/feed.xml', ...KINDS.map((kind) => `/export/${kind}`)]
/** What ends with an error is a page of the JavaScript. */
const OWN = PATHS.filter((path) => !/none|late|broken/.test(path))
const HTML = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'accept-encoding': 'identity' }

describe.skipIf(!hasDuoryn)('an endpoint that a browser opens, in Duoryn', () => {
  for (const options of ['', 'plugins: [logs(), requestId(), sessions(), etag()]'])
    describe(options || 'without options', () => {
      let app: ReturnType<typeof bothServers>
      let both: Both
      beforeAll(async () => {
        app = bothServers('duoryn-opened', FILES)
        both = await app.serve('opened', options, {
          SESSION_SECRET: 'a secret of thirty-two letters!!',
        })
      }, 600_000)
      afterAll(() => app?.end())

      for (const path of PATHS)
        test(path, async () => {
          for (const method of ['GET', 'HEAD', 'DELETE']) {
            const init = { method, headers: HTML }
            const [duo, right] = [
              await got(both.duo, path, init),
              await got(both.alone, path, init),
            ]
            for (const { headers } of [duo, right])
              for (const one of headers) if (one[0] === 'x-request-id') one[1] = 'id'
            expect(duo, method).toEqual(right)
          }
        })
      test('the program answers what is no error', async () => {
        const waits: string[] = []
        await both.withoutJavaScript(async () => {
          for (const path of OWN) {
            const signal = AbortSignal.timeout(1500)
            await fetch(both.duo + path, { headers: HTML, signal, redirect: 'manual' }).catch(() =>
              waits.push(path),
            )
          }
        })
        expect(waits, both.log).toEqual([])
      })
      test('the log has each line once', async () => {
        await Bun.sleep(300)
        const { alone, duo } = both.written()
        const told = (log: string): number => log.split('exported').length
        // The program has been asked once more, for two of them.
        expect(told(duo.out)).toBe(told(alone.out) + 2)
      })
    })
})
