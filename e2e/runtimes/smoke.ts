/** The same checks for every runtime: `bun e2e/runtimes/smoke.ts http://localhost:PORT`. */
const base = process.argv[2] as string
const html = { accept: 'text/html' }
const results: [string, boolean, string | undefined][] = []
const check = async (name: string, fn: () => Promise<boolean | string>) => {
  try {
    const r = await fn()
    results.push([name, r === true, r === true ? undefined : String(r)])
  } catch (e) {
    results.push([name, false, String(e)])
  }
}
const get = (path: string, init: RequestInit = {}) =>
  fetch(base + path, {
    ...init,
    headers: { ...html, ...(init.headers as object) },
    redirect: 'manual',
  })

await check('home renders', async () => (await (await get('/')).text()).includes('</html>'))
await check('island page + its JS chunk', async () => {
  const t = await (await get('/counter')).text()
  const src = /data-c="([^"]+)"/.exec(t)?.[1]
  if (!src) return 'no island'
  const js = await fetch(base + src)
  return js.status === 200 && (js.headers.get('content-type') ?? '').includes('javascript')
    ? true
    : `${js.status} ${js.headers.get('content-type')}`
})
await check('favicon', async () =>
  (await fetch(`${base}/favicon.svg`)).headers.get('content-type')?.includes('svg') ? true : 'bad',
)
await check('prerendered /about', async () =>
  (await (await get('/about')).text()).includes('Built at'),
)
await check('ISR /news cache header', async () => {
  await get('/news')
  const h = (await get('/news')).headers.get('x-fyrqo-cache')
  return h === 'HIT' || h === 'STALE' || h === 'MISS' ? true : `header=${h}`
})
await check('streaming /stream completes', async () => {
  const t = await (await get('/stream?slow=300')).text()
  return t.includes('<template data-fq') && t.includes('</html>') ? true : t.slice(0, 200)
})
await check('client-only /chart', async () =>
  (await (await get('/chart')).text()).includes('data-u') ? true : 'no client-only island',
)
await check('404 status', async () => (await get('/definitely-missing')).status === 404)
await check('ETag + 304', async () => {
  const tag = (await get('/counter')).headers.get('etag')
  if (!tag) return 'no etag'
  return (await get('/counter', { headers: { 'if-none-match': tag } })).status === 304
})
await check('HEAD has no body', async () => {
  const r = await get('/counter', { method: 'HEAD' })
  return r.status === 200 && (await r.text()) === ''
})
await check(
  'cross-site form refused',
  async () =>
    (
      await fetch(`${base}/news/refresh`, {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'a=1',
      })
    ).status === 403,
)
await check(
  'endpoint POST works same-site',
  async () => (await fetch(`${base}/news/refresh`, { method: 'POST' })).status === 200,
)
await check('hooks.ts ran', async () =>
  ((await get('/counter')).headers.get('server-timing') ?? '').startsWith('app;dur')
    ? true
    : 'no server-timing',
)
await check('a function that never ends is an error of its request', async () => {
  const deep = async () => (await get('/api/semantics/deep')).text()
  const before = await deep()
  const { caught = [] }: { caught?: string[] } = JSON.parse(before)
  if (!caught.length || caught.some((name) => name !== 'RangeError')) return before.slice(0, 200)
  const { status } = await get('/api/semantics/deep?throw')
  return status === 500 && (await deep()) === before ? true : `${status}, and then not the same`
})
await check('error page hides details', async () => {
  const r = await get('/errors/crash')
  const t = await r.text()
  return r.status === 500 && !t.includes('secret database detail') ? true : `${r.status}`
})

let failed = 0
for (const [name, ok, why] of results) {
  console.log(`${ok ? '✓' : '✗'} ${name}${why ? `  — ${why}` : ''}`)
  if (!ok) failed++
}
console.log(failed ? `${failed} FAILED` : 'ALL PASS')
process.exit(failed ? 1 : 0)

export {}
