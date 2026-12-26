/**
 * The cases of `scripts/rust-parity.ts` for examples/basic's returned answers, error pages and API contract (RFC 0019):
 * security, versions and deprecation, route rules, and where they meet; for what compiled code does with values that
 * are not there, with constants and with deep calls; and for examples/rust-app's built-in plugins (RFC 0031 §1). Both
 * runtimes must answer each the same.
 */

import { CACHE_STATE_HEADER } from '../packages/fyrqo/src/config/defaults.ts'

/** One request, sent to both runtimes. */
export interface Case {
  path: string
  method?: string
  headers?: Record<string, string>
  body?: string
  /** What both must answer, where the same wrong answer from both would say nothing. */
  status?: number
}

/** A JSON body's content type. */
export const json = { 'content-type': 'application/json' }

/** examples/basic: what portable code must do as JavaScript does. More of it is in `/api/semantics` itself. */
const semanticsCases: Case[] = [
  { path: '/api/semantics/missing' },
  { path: '/api/semantics/missing?name=x' },
  ...['error', 'none', 'redirect', 'caught'].flatMap((as) => [
    { path: `/api/semantics/missing?as=${as}` },
    { path: `/api/semantics/missing?as=${as}&name=x` },
  ]),
  // A body that is what its type says, three that are not, and one that is no JSON.
  ...[
    '{"name":"Ada","tags":["ab","c"],"team":{"name":"blue"}}',
    '{"name":"Bo","tags":[],"team":null}',
    '{"name":5,"tags":["ab"]}',
    'null',
    '{"name":',
  ].flatMap((body) =>
    ['', '?caught'].map((query) => ({
      path: `/api/semantics/missing${query}`,
      method: 'POST',
      headers: json,
      body,
    })),
  ),
  // Twice: what a module makes when it is loaded is the same on the next request.
  { path: '/api/semantics/constants' },
  { path: '/api/semantics/constants' },
  { path: '/api/semantics/exports', status: 200 },
  { path: '/api/semantics/loops', status: 200 },
  { path: '/api/semantics/loops?text=a,,,b&up=0', status: 200 },
  { path: '/api/semantics/loops?up=9', status: 503 },
  { path: '/api/semantics/collections', status: 200 },
  { path: '/api/semantics/collections?words=b%20a%20b%20%20c%20a%20b', status: 200 },
  { path: '/collections', headers: { accept: 'text/html' }, status: 200 },
  // A function that never ends is one request's error: the server goes on.
  { path: '/api/semantics/deep?throw' },
  { path: '/api/semantics/deep?later' },
  { path: '/api/semantics/deep?drop' },
  { path: '/api/semantics/deep' },
]

/**
 * examples/basic: an answer (`error()`, `notFound()`, `redirect()`) a guard, a loader, an action, a hook or an
 * endpoint returns, however it is written.
 */
const answerCases: Case[] = [
  ...['variable', 'choice', 'try', 'caught', 'none'].flatMap((as): Case[] => [
    { path: `/errors/returned?at=guard&as=${as}`, headers: { accept: 'text/html' } },
    { path: `/errors/returned?at=loader&as=${as}`, headers: { accept: 'text/html' } },
    {
      path: `/errors/returned?as=${as}`,
      method: 'POST',
      headers: { ...json, accept: 'text/html', origin: 'http://localhost' },
      body: '{}',
    },
  ]),
  ...['?hook=error', '?hook=redirect', '', '?id=1', '?id=2', '?id=moved'].map((query) => ({
    path: `/api/returned${query}`,
  })),
]

/**
 * examples/basic: guarded folders, asked as a visitor, a member of the team, another team's member and the owner. An
 * error page is drawn inside the layouts that let the visitor in. At an address without a route the guards decide which
 * 404 it is, and their answer is not sent.
 */
const errorPageCases: Case[] = [
  '/blue',
  '/blue?as=blue',
  '/blue/xyz',
  '/blue/xyz?as=red',
  '/blue/xyz?as=blue',
  '/a%20b/xyz?as=a%20b',
  '/%E0/xyz?as=blue',
  '/blue/billing?role=owner',
  '/blue/billing?as=blue',
  '/blue/billing/xyz?as=blue',
  '/blue/billing/xyz?as=blue&role=owner',
  '/blue/billing?as=blue&role=owner&invoice=7',
  // The folder's rate limit (14) counts all but the malformed address above: this is the last it lets pass. After it
  // the guard is not asked, the 404 does not tell, and a page of the folder is a 429.
  ...[
    '/blue/xyz?as=blue',
    '/blue?as=blue',
    '/blue/abc?as=blue',
    '/blue/abc?as=blue',
    '/blue?as=blue',
  ],
].map((path) => ({ path: `/errors/teams${path}`, headers: { accept: 'text/html' } }))

/** Those, then `/api/v1/greeting`, `/api/v2/greeting`, `/api/rules` and `/api/v1/drafts`, in order. */
export const apiCases: Case[] = [
  ...semanticsCases,
  ...answerCases,
  ...errorPageCases,
  { path: '/api/transfer?q=a+b' },
  { path: '/api/transfer?cursor=second+%2B+page' },
  { path: '/api/transfer/events', headers: { accept: 'text/event-stream' } },
  { path: '/api/transfer/file', headers: { range: 'bytes=1-3', 'if-range': '"v1"' } },
  { path: '/api/transfer/file', headers: { range: 'bytes=12-' } },
  { path: '/api/transfer/file', headers: { 'if-none-match': '"v1"' } },
  ...[
    { text: 'ok', type: 'text/plain' },
    { text: 'ok', type: 'Text/Plain; charset=UTF-8' },
    { text: 'ok', type: 'text/plainx' },
    { text: 'this input is too big', type: 'text/plain' },
  ].map(({ text, type }) => ({
    path: '/api/transfer/file',
    method: 'POST',
    headers: { origin: 'http://localhost', 'content-type': 'multipart/form-data; boundary=b' },
    body:
      `--b\r\nContent-Disposition: form-data; name="note"; filename="note.txt"\r\nContent-Type: ${type}\r\n\r\n` +
      text +
      '\r\n--b--\r\n',
  })),

  // Security (`api.securityCheck: 'enforce'`), versions and deprecation (RFC 0019): a 401 with both challenges, then each credential; the version
  // header picks the folder, a path version wins, an unknown one is the path's own 404. `Deprecation` and `Sunset`
  // on every answer of /api/v1/greeting, `Vary: Api-Version` on every endpoint's.
  { path: '/api/v1/greeting' },
  { path: '/api/v1/greeting', headers: { authorization: 'Bearer' } },
  { path: '/api/v1/greeting', headers: { authorization: 'bearer t0ken' } },
  { path: '/api/v1/greeting', headers: { 'x-api-key': 'k' } },
  { path: '/api/greeting', headers: { 'api-version': '1' } },
  { path: '/api/greeting', headers: { 'api-version': '1', authorization: 'Bearer t' } },
  { path: '/api/greeting?name=Ada', headers: { 'api-version': '2' } },
  { path: '/api/v2/greeting' },
  { path: '/api/v2/greeting', headers: { 'api-version': '1' } },
  { path: '/api/greeting', headers: { 'api-version': '3' } },
  { path: '/api/greeting', headers: { 'api-version': '../x' } },
  { path: '/api/greeting' },
  // Route rules: the config's path rules, the route's over them, the method's over both, the handler's header
  // over all; a body over the method's limit, and its rate limit (2 a minute) counted under the method.
  { path: '/api/rules' },
  { path: '/api/rules', method: 'POST', headers: json, body: '{"note":"hi"}' },
  { path: '/api/rules', method: 'POST', headers: json, body: '{"note":"far too long a note"}' },
  { path: '/api/rules', method: 'POST', headers: json, body: '{"note":"again"}' },
  { path: '/api/rules', method: 'POST', headers: json, body: '{"note":"past"}' },
  // Route rules with security and versions: /api/v1/drafts is kept by URL (`drafts: 1` twice), and the same
  // endpoint picked by `Api-Version: 1` is not (2, then 3). A missing token is a 401 before the body limit's 413,
  // also with a body over it; with the token, the 413, then the answer by header, with `Vary: Api-Version`.
  { path: '/api/v1/drafts' },
  { path: '/api/v1/drafts' },
  { path: '/api/drafts', headers: { 'api-version': '1' } },
  { path: '/api/drafts', headers: { 'api-version': '1' } },
  { path: '/api/v1/drafts', method: 'POST', headers: json, body: `{"text":"${'x'.repeat(40)}"}` },
  {
    path: '/api/v1/drafts',
    method: 'POST',
    headers: { ...json, authorization: 'Bearer t' },
    body: `{"text":"${'x'.repeat(40)}"}`,
  },
  { path: '/api/v1/drafts', method: 'POST', headers: json, body: '{"text":"hi"}' },
  {
    path: '/api/drafts',
    method: 'POST',
    headers: { ...json, authorization: 'Bearer t', 'api-version': '1' },
    body: '{"text":"hi"}',
  },
]

/**
 * examples/rust-app's built-in plugins (RFC 0031 §1). `cors()`: a preflight from the allowed origin, one from another
 * (403), and an answer with the allowed origin's headers. `rateLimit()`: three a window for /api/documented, all
 * clients together, which the cases before asked twice, so the second here is a 429. `cache({ cdn })` tags the
 * answers of `/api/lines` (`Cache-Tag: lines`), asked before.
 */
export const builtinCases: Case[] = [
  // RFC 0036. The same app plugins and validation wrap a Rust-first JSON endpoint on both runtimes.
  ...['/api/stats/12', '/api/stats/3?trim=true', '/api/stats/-1', '/api/stats/2?trim=x'].map(
    (path) => ({ path, method: 'POST', headers: json, body: '"  one two"' }),
  ),
  { path: '/api/stats/2', method: 'POST', headers: json, body: 'false' },
  // The function's `Err`: its text is for the log.
  {
    path: '/api/stats/20000',
    method: 'POST',
    headers: json,
    body: `"${'x'.repeat(10_001)}"`,
    status: 500,
  },
  // The layouts of the folder a Rust endpoint is in by its URL: a guard that reads `ctx.params.orgId` and what the app's hook left on `ctx.locals`, a `before` hook,
  // a body limit and a header. Then a route group's, by the folder in it and by its name in the path, with a rate limit.
  { path: '/orgs/acme/members/7', status: 403 },
  { path: '/orgs/acme/members/7', headers: { 'x-member': 'other' }, status: 403 },
  { path: '/orgs/acme/members/7', headers: { 'x-member': 'acme' }, status: 200 },
  { path: '/orgs/acme/members/x', headers: { 'x-member': 'acme' }, status: 400 },
  { path: '/orgs/closed/members/7', headers: { 'x-member': 'closed' }, status: 410 },
  ...[
    { body: '"Ada"', member: 'acme', status: 200 },
    { body: '"Ada"', member: 'other', status: 403 },
    { body: JSON.stringify('x'.repeat(40)), member: 'acme', status: 413 },
  ].map(({ body, member, status }) => ({
    path: '/orgs/acme/members/7',
    method: 'PUT',
    headers: { ...json, 'x-member': member },
    body,
    status,
  })),
  { path: '/queue', status: 403 },
  { path: '/queue', headers: { 'x-member': 'staff' }, status: 200 },
  { path: '/(staff)/queue', headers: { 'x-member': 'staff' }, status: 404 },
  { path: '/reports/2026', status: 403 },
  { path: '/reports/2026', headers: { 'x-member': 'staff' }, status: 200 },
  { path: '/reports/2026', headers: { 'x-member': 'staff' }, status: 429 },
  {
    path: '/api/hello',
    method: 'OPTIONS',
    headers: {
      origin: 'https://app.example.com',
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'x-tenant-id',
    },
  },
  {
    path: '/api/hello',
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
  },
  { path: '/api/hello?name=Ada', headers: { origin: 'https://app.example.com' } },
  { path: '/api/documented' },
  { path: '/api/documented' },
]

/** The headers the built-ins set, compared on every case: `cors()`, `cache({ cdn })`, `securityHeaders()`. */
export const BUILTIN_HEADERS = [
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-allow-credentials',
  'access-control-expose-headers',
  'access-control-max-age',
  'cache-tag',
  'x-frame-options',
  'x-content-type-options',
  'content-security-policy',
  'referrer-policy',
]

/** Header parity at the application boundary, before host-specific compression. */
export function headersToCompare(c: Case, compareVary: boolean): string[] {
  return [
    'content-type',
    'location',
    'cache-control',
    // Whether a copy was used: also behind the app's hook, where only the server keeps one (`/api/lines`).
    CACHE_STATE_HEADER,
    'etag',
    ...(c.path.startsWith('/api/transfer')
      ? ['content-range', 'accept-ranges', 'last-modified', 'link', 'x-content-type-options']
      : []),
    'allow',
    // Set by the `after` hooks of examples/basic (RFC 0019 §6), and by its `handle` (`ctx.route.id`).
    'x-hooks',
    'x-hooks-route',
    'x-route',
    // `ctx.path`, set by the hooks of examples/i18n.
    'x-path',
    // RFC 0019: the 401's challenges, an operation's lifecycle, and the version header's Vary.
    'www-authenticate',
    'deprecation',
    'sunset',
    // Set by the tenant plugin of examples/rust-app (RFC 0031), and by the rules of its layouts.
    'x-tenant',
    'x-section',
    ...BUILTIN_HEADERS,
    ...(compareVary ? ['vary'] : []),
  ]
}
