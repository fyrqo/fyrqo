/** Where a request was sent, as a proxy in front of a server in Duoryn says it: the same as on Bun. */
import { afterAll, describe, expect, test } from 'bun:test'
import forwarded from '../crates/fyrqo/tests/fixtures/forwarded.json'
import { bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const FILES = {
  'src/routes/where/+server.ts': `import { json } from 'fyrqo/server'
import type { EndpointHandler } from 'fyrqo/router'
export const GET: EndpointHandler = ({ url }) =>
  json([url.origin, url.protocol, url.host, url.hostname, url.port, url.href])
`,
  'src/routes/about/+page.tsx': 'export default () => <h1>About</h1>\n',
}

const app = bothServers('fyrqo-proxied', FILES)
afterAll(() => app.end())

/** What a proxy is believed, by the options of the server. */
const SERVERS = {
  'the last proxy, with the host that it names': { trustProxy: 1, forwardedHost: true },
  'the last proxy, without a host': { trustProxy: 1 },
  'any proxy': { trustProxy: true, forwardedHost: true },
  'two proxies with `Forwarded`': { trustProxy: 2, forwardedHeaders: 'forwarded' },
  nobody: { forwardedHost: true },
}

/** Beside those that all servers answer alike. */
const MORE: [string, string][][] = [
  [],
  [['x-forwarded-proto', 'https']],
  [
    ['x-forwarded-proto', 'HTTPS'],
    ['x-forwarded-host', 'shop.example'],
  ],
  [
    ['x-forwarded-proto', 'wss'],
    ['x-forwarded-host', 'shop.example:8080'],
  ],
  [
    ['x-forwarded-proto', 'https'],
    ['x-forwarded-host', 'shop.example:443'],
  ],
  [
    ['x-forwarded-proto', 'http'],
    ['x-forwarded-host', 'SHOP.example:80'],
  ],
  [['x-forwarded-host', 'a/b']],
  [['x-forwarded-host', '']],
  [
    ['host', 'inner.example:443'],
    ['x-forwarded-proto', 'https'],
  ],
  [['forwarded', 'for=192.0.2.1;proto=https;host="shop.example:8443", for=10.0.0.1']],
  [['forwarded', 'Proto="https"; HOST=shop.example, for=10.0.0.1']],
  [['forwarded', 'host="[2001:db8::1]:9";proto=https, for=10.0.0.1']],
]

describe.if(hasDuoryn)('a server in Duoryn behind a proxy', () => {
  for (const [name, server] of Object.entries(SERVERS))
    test(name, async () => {
      const both = await app.serve(name.replace(/\W/g, ''), () => {
        const more = "app: { trailingSlash: 'ignore' }, plugins: [etag()]"
        return `server: ${JSON.stringify(server)}, ${more}`
      })
      expect(both.log).toMatch(/Duoryn answers .*GET \/where/)
      const sent = [...forwarded.cases.map(({ headers }) => headers), ...MORE]
      for (const headers of sent)
        for (const path of ['/where', '/about']) {
          const named = headers.some(([name]) => name === 'host')
          const all = named ? headers : [['host', 'inner.example'], ...headers]
          const init = {
            headers: all.map(([name = '', value = '']): [string, string] => [name, value]),
          }
          const [alone, duo] = await Promise.all([
            got(both.alone, path, init),
            got(both.duo, path, init),
          ])
          expect({ sent: headers, ...duo }).toEqual({ sent: headers, ...alone })
        }
      // What a visitor of a usual site gets, the program answers itself.
      await both.withoutJavaScript(async () => {
        const headers = { 'x-forwarded-proto': 'https', host: 'shop.example' }
        const answer = await fetch(`${both.duo}/where`, { headers })
        const origin =
          'trustProxy' in server && !('forwardedHeaders' in server) ? 'https:' : 'http:'
        expect((await answer.json()).slice(1, 4)).toEqual([origin, 'shop.example', 'shop.example'])
      })
    }, 60_000)
})
