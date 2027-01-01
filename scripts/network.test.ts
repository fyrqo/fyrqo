/**
 * Nothing calls home (RFC 0018, docs/guide/air-gapped.md): every place in the `fyrqo` package and the crates that
 * can open a connection is listed here, with why. The TS sources are parsed, so a `fetch` in a string or a comment,
 * a method named `fetch` or a property key is not one; a reference to the global `fetch`, `WebSocket`,
 * `WebTransport`, `EventSource`, `XMLHttpRequest`, `RTCPeerConnection` or `navigator.sendBeacon`, or an import of a Node network
 * module, is. A new one fails until it is reviewed and added; one that goes away fails until it is removed here.
 *
 * Code the build writes out as text is not parsed here: the PWA service worker (`cli/pwa.ts`, which fetches the
 * app's own pages and files) and the generated Worker entries. They are reviewed with those files.
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'

const ROOT = join(import.meta.dir, '..')

/** The files that can connect, and to what. The air-gapped page says the same in prose. */
const ALLOWED: Record<string, string> = {
  // Servers: they accept connections, and import the Node modules to do so.
  'packages/fyrqo/src/serve/hosts/node.ts':
    'the Node request and upgrade bridge imports node:http status codes for the listening server',
  'packages/fyrqo/src/serve/hosts/aside.ts':
    'a local socket to the processes that answer long calculations, in a folder that only this user can open',
  'packages/fyrqo/src/serve/hosts/aside-server.ts':
    'the listening end of that socket (`node:http`)',
  'packages/fyrqo/src/serve/hosts/request-body.ts':
    "the request bodies of the Node server import node:http2's codes, to end a stream that sends for nothing",
  'packages/fyrqo/src/serve/hosts/listeners.ts':
    'the Node server (`node:http`, `node:http2`, `node:net`; Bun too for client certificates and PROXY headers)',
  'packages/fyrqo/src/serve/program.ts':
    "a local socket for the program with the app's Duoryn functions, in a folder that only this user can open",
  // Run time, opt-in
  'packages/fyrqo/src/serve/telemetry.ts':
    'the OTLP exporter posts to the collector `server.telemetry` names (off unless set)',
  'packages/fyrqo/src/serve/server.ts': 'the same exporter gets the `fetch` of the host',
  'packages/fyrqo/src/serve/hosts/duoryn-traces.ts':
    'the same exporter, for what a server in Duoryn answers itself',
  'packages/fyrqo/src/server/inventory.ts':
    "`security.report` posts change reports to the URL it names (off unless set), through the app's `fetch`",
  'packages/fyrqo/src/server/outbound.ts':
    "the app's own `fetch` in server code (RFC 0025), within `server.fetch` (its hosts limited by `allow`)",
  'packages/fyrqo/src/server/fetch-public.ts':
    '`fetchPublic()` of the app (RFC 0045), to public addresses only and within `server.fetch`: the Workers and test cases',
  'packages/fyrqo/src/server/public-net.ts':
    'what `fetchPublic()` connects with on Node, Bun and Deno: to an address that was checked',
  'packages/fyrqo/src/server/cdn.ts':
    "`revalidateTag()` purges the host's CDN (`app.cdn`: on with the Cloudflare, Vercel and Netlify adapters), through the outbound `fetch`",
  // The browser, to the app's own server
  'packages/fyrqo/src/cli/dev-hosts.ts':
    'no connection: `isIP` of `node:net` tells an address from a name in what a request asks the development server for',
  'packages/fyrqo/src/cli/dev-stack.ts':
    'the development error overlay maps same-origin asset positions through the local dev server',
  'packages/fyrqo/src/dom/router.ts': 'client navigation and prefetching',
  'packages/fyrqo/src/i18n/swap.ts': 'the same page in another locale',
  'packages/fyrqo/src/i18n/translators.ts':
    'the translation service the app names by its address, with the texts of listed pages; https but on its own network, no redirects',
  'packages/fyrqo/src/realtime/webtransport.ts':
    'explicit WebTransport sessions to the configured channel origin',
  'packages/fyrqo/src/realtime/client.ts': 'realtime channels (WebSocket, then SSE)',
  'packages/fyrqo/src/realtime/rtc.ts':
    "`peer()`: WebRTC between the app's visitors, through the ICE servers the app passes (none by default)",
  'packages/fyrqo/src/openapi/client.ts': 'the typed API client, to the base URL the app gives it',
  'packages/fyrqo/src/openapi/rpc.ts': 'the typed Connect client, to the origin the app gives it',
  'packages/fyrqo/src/cli/deploy/peers.ts':
    'Opt-in app handoff sends metadata to just the two private local app sockets.',
  'packages/fyrqo/src/cli/deploy/proxy.ts':
    'Opt-in TCP proxy to two fixed app endpoints with a local Unix control socket for the selected service.',
  // Development and tests only
  'packages/fyrqo/src/cli/clients.ts':
    '`fyrqo sync` fetches the OpenAPI document of each client the config names by URL (never a build), and `fyrqo api diff` a document given as a URL',
  'packages/fyrqo/src/cli/translator/models.ts':
    "`fyrqo translator` alone: Mozilla's models and the engine from npm, each checked against its hash",
  'packages/fyrqo/src/cli/i18n/drafts.ts':
    'Only explicit i18n translate jobs may POST approved static messages to a configured HTTPS provider. No redirects, dry runs or build requests.',
  'packages/fyrqo/src/cli/dev-client.ts': '`fyrqo dev`: the page reloads from the dev server',
  'packages/fyrqo/src/cli/dev-runtime.ts':
    '`fyrqo dev`: asks the compiled server of the app over a socket on this machine',
  'packages/fyrqo/src/adapters/cloudflare/dev.ts':
    '`fyrqo dev` on Cloudflare: cron runs on the local Worker',
  'packages/fyrqo/src/adapters/cloudflare/dev-worker.ts':
    '`fyrqo dev` on Cloudflare: the local Worker',
  'packages/fyrqo/src/cli/testing/app.ts':
    "`fyrqo/test`'s `loadApp`: requests to the app under test",
  'packages/fyrqo/src/cli/testing/fetch.ts': "`fyrqo/test`'s fetch mock, which wraps the real one",
  // Rust
  'crates/fyrqo-server/src/otlp.rs': 'the OTLP exporter (off unless `server.telemetry` is set)',
  'crates/fyrqo-server/src/outbound.rs':
    "the app's own `fetch`, compiled to Rust: the HTTP client, built only when the app calls `fetch`",
  'crates/fyrqo-server/src/outbound_names.rs':
    'no connection of its own: the lookup of a name for that client, checked for `fetchPublic()`',
  'crates/fyrqo-server/src/server/straight/both_ways.rs':
    'tests only (`cfg(test)`): asks the server that the test itself started on 127.0.0.1',
  'crates/fyrqo-worker/src/outbound.rs':
    "the app's own `fetch` on the Rust Worker, through `worker::Fetch`",
}

const GLOBALS = new Set([
  'fetch',
  'WebSocket',
  'WebTransport',
  'EventSource',
  'XMLHttpRequest',
  'RTCPeerConnection',
])
const MODULE = /^(?:node:)?(?:http|https|http2|net|tls|dns|dgram)(?:\/|$)/
/** Properties of these objects that reach the network: `globalThis.fetch`, `navigator.sendBeacon`. */
const HOLDERS = new Set(['globalThis', 'window', 'self', 'navigator'])
/** Keys that hold types or names, never a value read at run time. */
const TYPE_KEYS = new Set(['typeAnnotation', 'returnType', 'typeParameters', 'typeArguments'])

interface SyntaxNode {
  type: string
  [key: string]: unknown
}

const isNode = (v: unknown): v is SyntaxNode =>
  typeof v === 'object' && v !== null && 'type' in v && typeof v.type === 'string'

const nameOf = (v: unknown): string | undefined =>
  isNode(v) && v.type === 'Identifier' && typeof v.name === 'string' ? v.name : undefined

/** Whether a TS source can open a connection. */
function connects(file: string, source: string): boolean {
  const { program } = parseSync(file, source)
  let found = false
  const visit = (node: SyntaxNode): void => {
    if (found || (node.type.startsWith('TS') && !node.type.endsWith('Expression'))) return
    const t = node.type
    if (t === 'Identifier' && GLOBALS.has(String(node.name))) found = true
    const source =
      isNode(node.source) && typeof node.source.value === 'string' ? node.source.value : ''
    const typeOnly = node.importKind === 'type'
    if ((t === 'ImportDeclaration' || t === 'ImportExpression') && !typeOnly && MODULE.test(source))
      found = true
    // `process.getBuiltinModule('node:http')`: how server code has a module that not every host has.
    const [first] = t === 'CallExpression' && Array.isArray(node.arguments) ? node.arguments : []
    if (isNode(first) && first.type === 'Literal' && MODULE.test(String(first.value))) {
      const callee = isNode(node.callee) ? node.callee : undefined
      if (nameOf(callee?.property) === 'getBuiltinModule') found = true
    }
    if (t === 'ImportDeclaration' || (t === 'ExportNamedDeclaration' && node.exportKind === 'type'))
      return
    for (const [key, child] of Object.entries(node)) {
      if (TYPE_KEYS.has(key)) continue
      // A name, not a reference: `a.fetch`, `{ fetch: … }`, `fetch() {}` (unless computed, or `{ fetch }`).
      if (key === 'property' && t === 'MemberExpression' && node.computed !== true) {
        const holder = nameOf(node.object)
        const name = nameOf(child)
        if (holder && name && HOLDERS.has(holder) && (GLOBALS.has(name) || name === 'sendBeacon'))
          found = true
        continue
      }
      if (key === 'key' && node.computed !== true && node.shorthand !== true) continue
      // Declared names (`const fetch = …`, `function fetch() {}`) and labels.
      if (key === 'label' || key === 'id') continue
      for (const c of Array.isArray(child) ? child : [child]) if (isNode(c)) visit(c)
    }
  }
  for (const statement of program.body) if (isNode(statement)) visit(statement)
  return found
}

const files = (dir: string, ext: RegExp): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => ext.test(f) && !f.endsWith('.d.ts'))
    .map((f) => relative(ROOT, join(dir, f)))

/** Rust code that dials out: a TCP or UDP connect, an HTTP client. Servers bind and accept instead. */
const RUST_CONNECTS =
  /TcpStream::connect|UdpSocket::connect|client::conn|client::legacy|reqwest::|ureq::|Endpoint::client|worker::Fetch/

test('every place that can open a connection is reviewed', () => {
  const ts = [
    ...files(join(ROOT, 'packages', 'fyrqo', 'src'), /\.tsx?$/),
    ...files(join(ROOT, 'packages', 'create-fyrqo', 'src'), /\.ts$/),
  ].filter((f) => connects(f, readFileSync(join(ROOT, f), 'utf8')))
  const rust = files(join(ROOT, 'crates'), /\/src\/.*\.rs$/).filter((f) =>
    RUST_CONNECTS.test(
      // Code, not its comments (`//!` docs name the clients they talk about) nor the tests at its end.
      readFileSync(join(ROOT, f), 'utf8')
        .replace(/^#\[cfg\(test\)\]\nmod \w+ \{[\s\S]*/m, '')
        .split('\n')
        .filter((l) => !l.trimStart().startsWith('//'))
        .join('\n'),
    ),
  )
  expect([...ts, ...rust].sort()).toEqual(Object.keys(ALLOWED).sort())
})

test('the parser sees references, not names', () => {
  const yes = [
    'await fetch(url)',
    'const f = options.fetch ?? fetch',
    'const x = { fetch }',
    'globalThis.fetch(url)',
    'navigator.sendBeacon(url, body)',
    'new WebSocket(url)',
    'new WebTransport(url)',
    "import { request } from 'node:https'",
    "const net = await import('node:net')",
  ]
  const no = [
    'server.fetch(request)',
    'const app = { fetch(request) { return request } }',
    'const app = { fetch: handler }',
    'class A { async fetch(r) { return r } }',
    "const s = 'fetch(url)'",
    '// fetch(url)',
    'let f: typeof fetch',
    'interface Host { fetch(r: Request): Promise<Response> }',
    "import type { Socket } from 'node:net'",
    "import { readFile } from 'node:fs'",
  ]
  for (const code of yes) expect(connects('a.ts', code), code).toBe(true)
  for (const code of no) expect(connects('a.ts', code), code).toBe(false)
})
