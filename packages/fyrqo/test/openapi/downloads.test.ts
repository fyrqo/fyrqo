/** `file()`: what a second visit is told. The validators have to change whenever the content does. */
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHandler } from '#server'
import { file } from '../../src/openapi/index.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-downloads-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** An endpoint that returns `source()` with ranges on. */
function endpoint(source: () => Response | Blob) {
  const handle = createHandler({
    manifest: { loader: '', islands: {} },
    routes: [
      {
        id: '',
        pattern: '/',
        layouts: [],
        endpoint: { GET: () => file(source(), { range: true }) },
      },
    ],
  })
  return (headers: Record<string, string> = {}) => handle(new Request('https://host/', { headers }))
}

/** What a browser sends with its second visit, and what a cut download sends to go on. */
async function visitTwice(first: () => Blob | Response, second: () => Blob | Response) {
  let now = first
  const send = endpoint(() => now())
  const seen = await send()
  await seen.text()
  const etag = seen.headers.get('etag')
  const date = seen.headers.get('last-modified')
  now = second
  const again = await send({
    ...(etag ? { 'if-none-match': etag } : {}),
    ...(date ? { 'if-modified-since': date } : {}),
  })
  const check = date ?? etag
  const resumed = await send({ range: 'bytes=4-', ...(check ? { 'if-range': check } : {}) })
  return { etag, date, status: again.status, text: await again.text(), resumed: resumed.status }
}

test('a generated blob or upload of the same length is never taken for the earlier one', async () => {
  for (const make of [
    (text: string) => new Blob([text], { type: 'text/csv' }),
    // An upload has no date of its own: Bun gives it 0.
    (text: string) => new File([text], 'report.csv', { lastModified: 0 }),
    (text: string) => new File([text], 'report.csv', { lastModified: Date.now() + 86_400_000 }),
  ]) {
    const seen = await visitTwice(
      () => make('day 21'),
      () => make('day 22'),
    )
    expect(seen).toMatchObject({ etag: null, date: null, status: 200, text: 'day 22' })
  }
  // A blob has no validator, so a range without `If-Range` is all it can answer in part.
  const part = await endpoint(() => new Blob(['abcdef']))({ range: 'bytes=2-3' })
  expect([part.status, await part.text()]).toEqual([206, 'cd'])
})

test('a buffered response without a date is compared by its content', async () => {
  const day = (n: number) => () => new Response(`day ${n}`)
  const seen = await visitTwice(day(21), day(22))
  expect(seen).toMatchObject({ date: null, status: 200, text: 'day 22', resumed: 200 })
  const same = await visitTwice(day(21), day(21))
  expect(same).toMatchObject({ date: null, status: 304, resumed: 200 })
})

test('a file with a known date is compared by size and date', async () => {
  const at = join(dir, 'dated.txt')
  const put = (text: string, ms: number) => {
    writeFileSync(at, text)
    utimesSync(at, ms / 1000, ms / 1000)
  }
  put('day 21', 1_700_000_000_000)
  const dated = (text: string, lastModified: number) => () =>
    new File([text], 'report.csv', { lastModified })
  for (const same of [dated('day 21', 1_700_000_000_000), () => Bun.file(at)])
    expect(await visitTwice(same, same)).toMatchObject({
      date: 'Tue, 14 Nov 2023 22:13:20 GMT',
      status: 304,
      resumed: 206,
    })
  expect(
    await visitTwice(dated('day 21', 1_700_000_000_000), dated('day 22', 1_700_000_001_000)),
  ).toMatchObject({ status: 200, text: 'day 22', resumed: 200 })
})

test('a part of a Bun.file is a file of its own', async () => {
  const at = join(dir, 'pack.bin')
  writeFileSync(at, 'aaBCDEFzz')
  const part = () => Bun.file(at).slice(2, 7)
  const range = await endpoint(part)({ range: 'bytes=1-2' })
  expect([range.status, await range.text()]).toEqual([206, 'CD'])
  expect(range.headers.get('content-range')).toBe('bytes 1-2/5')
  expect(await visitTwice(part, part)).toMatchObject({ status: 304, resumed: 206 })
})

test('a Bun.file that is kept between requests answers with the file as it is now', async () => {
  const at = join(dir, 'kept.txt')
  const put = (text: string, ms: number) => {
    writeFileSync(at, text)
    utimesSync(at, ms / 1000, ms / 1000)
  }
  put('first', 1_700_000_000_000)
  const kept = Bun.file(at)
  const send = endpoint(() => kept)
  const first = await send()
  expect(await first.text()).toBe('first')
  put('the second one', 1_750_000_000_000)
  const etag = first.headers.get('etag') ?? ''
  const second = await send({ 'if-none-match': etag })
  expect(second.status).toBe(200)
  expect(second.headers.get('etag')).toBeNull()
  // Bun 1.4 reads no more of it than there was at first.
  const now = await new Response(kept).text()
  expect(now).toBe(Bun.version.startsWith('1.4.') ? 'the s' : 'the second one')
  expect(await second.text()).toBe(now)
  expect(await (await send({ range: 'bytes=4-9' })).text()).toBe(now)
  put('3', 1_760_000_000_000)
  expect(await (await send()).text()).toBe('3')
  rmSync(at)
  expect((await send()).status).toBe(500)
})
