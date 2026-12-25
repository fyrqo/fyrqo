/** What the Rust build says of `fetch`, its options, its response and `Promise.all`. */
import { mistake, refused } from '../../targets/rule.ts'

const SUBSET =
  "Portable `fetch` takes a URL and an object literal of `method`, `headers`, `body`, `signal` and `redirect: 'follow'`."
const RESPONSE =
  'A fetch response is portable as `res.ok`, `res.status`, `res.statusText`, `res.headers.get(name)`, `await res.text()` and `await res.json()`.'
const RES = "const res = await fetch('https://example.com'); "

export const FETCH = {
  waited: refused(
    '`fetch()` that is not awaited where it is called',
    "const a = fetch('https://example.com')",
    // The global `fetch`, and nothing else: there is no `ctx.fetch` (RFC 0025).
    () =>
      '`fetch` is portable awaited where it is called: `const res = await fetch(url, { headers })`, or several at once in `await Promise.all([fetch(a), fetch(b)])`.',
  ),
  signal: refused(
    'another `signal` of `fetch()`',
    "await fetch('https://example.com', { signal: o })",
    () =>
      'A portable `signal` is `ctx.request.signal` (the call ends with the request), `ctx.signal` in a job, or `AbortSignal.timeout(ms)`. `server.fetch.timeoutMs` bounds every call.',
  ),
  optionsVariable: refused(
    'the options of `fetch()` in a variable',
    "await fetch('https://example.com', o)",
    () => `${SUBSET} Write the options in the call, not in a variable.`,
  ),
  optionsSpread: refused(
    'spread and computed options of `fetch()`',
    "await fetch('https://example.com', { ...o })",
    () => `${SUBSET} Spread and computed keys are not.`,
  ),
  redirect: refused(
    "`redirect: 'manual'` and `'error'`",
    "await fetch('https://example.com', { redirect: 'manual' })",
    () =>
      "`redirect: 'manual'` (or `'error'`) is not portable: redirects are followed, up to `server.fetch.redirects`. To see a redirect itself, make the request in a `rust:` function.",
  ),
  headers: refused(
    '`headers` that are not an object literal',
    "await fetch('https://example.com', { headers: o })",
    () =>
      'Portable `headers` are an object literal (`{ authorization: token }`): a `Headers` object or a variable is not.',
  ),
  body: refused(
    'binary and form bodies of `fetch()`',
    "await fetch('https://example.com', { method: 'POST', body: new FormData() })",
    (type: string) =>
      `A \`${type}\` body is not portable: send text, such as \`JSON.stringify(data)\` with a \`content-type\` header. Binary and form bodies go through a \`rust:\` function.`,
  ),
  option: refused(
    'other options of `fetch()`',
    "await fetch('https://example.com', { cache: 'no-store' })",
    (key: string) => `\`${key}\` is not a portable fetch option. ${SUBSET}`,
  ),
  spread: refused('spread arguments of `fetch()`', 'await fetch(...xs)', () => SUBSET),
  extra: mistake(
    'a third argument of `fetch()`',
    "await fetch('https://example.com', {}, 1)",
    () => SUBSET,
  ),
  noUrl: mistake('`fetch()` without a URL', 'await fetch()', () => '`fetch` needs a URL.'),
  request: refused(
    '`fetch(new Request(…))`',
    "await fetch(new Request('https://example.com'))",
    () => '`fetch(new Request(…))` is not portable: pass the URL and an object literal of options.',
  ),
  url: refused(
    '`fetch(new URL(…))`',
    "await fetch(new URL('https://example.com'))",
    () => 'Pass the URL as text, a template literal for one: `new URL()` is not portable.',
  ),
  responseHeaders: refused(
    'the headers of a response as a value',
    `${RES}const a = res.headers`,
    () => `Read a header with \`res.headers.get(name)\`. ${RESPONSE}`,
  ),
  responseStream: refused(
    '`res.body`',
    `${RES}const a = res.body`,
    () =>
      '`res.body` (a stream) is not portable: read the body with `await res.text()` or `await res.json()`, within `server.fetch.responseBytes`.',
  ),
  responseMember: refused(
    'other members of a response',
    `${RES}const a = res.url`,
    (name: string) => `\`res.${name}\` is not portable. ${RESPONSE}`,
  ),
  noArguments: mistake(
    'arguments of `res.text()` and `res.json()`',
    `${RES}const a = await res.text(1)`,
    (method: string) => `\`.${method}()\` takes no arguments.`,
  ),
  headersMethod: refused(
    "other methods of a response's headers",
    `${RES}const a = res.headers.has('a')`,
    (method: string) => `\`res.headers.${method}()\` is not portable. ${RESPONSE}`,
  ),
  headerName: mistake(
    '`res.headers.get()` without a name',
    `${RES}const a = res.headers.get()`,
    () => '`res.headers.get()` takes the header name.',
  ),
  chained: refused(
    '`.then()` of a response',
    "const a = await fetch('https://example.com').then((x) => x)",
    () => '`.then()` is not portable: `const res = await fetch(…)`, then `await res.json()`.',
  ),
  bodyAwait: refused(
    'a body that is not awaited where it is read',
    `${RES}const a = res.text()`,
    (method: string) => `Await the body: \`await res.${method}()\`.`,
  ),
  bodyBytes: refused(
    'the bytes of a response',
    `${RES}const a = await res.arrayBuffer()`,
    (method: string) =>
      `\`res.${method}()\` is not portable: portable code reads a body as text (\`await res.text()\`) or JSON. Binary bodies go through a \`rust:\` function.`,
  ),
  clone: refused(
    '`res.clone()`',
    `${RES}const a = res.clone()`,
    () => '`res.clone()` is not portable: read the body once, and keep what you read.',
  ),
  responseMethod: refused(
    'other methods of a response',
    `${RES}const a = res.toString()`,
    (method: string) => `\`res.${method}()\` is not portable. ${RESPONSE}`,
  ),
  allList: refused(
    '`Promise.all()` of a list made elsewhere',
    'const a = await Promise.all(xs)',
    () =>
      '`Promise.all` is portable over an array literal: `await Promise.all([fetch(a), fetch(b)])`.',
  ),
  allHoles: refused(
    '`Promise.all()` with a hole or spread',
    'const a = await Promise.all([...xs])',
    () => '`Promise.all` is portable over the calls written in the array, without holes or spread.',
  ),
} as const
