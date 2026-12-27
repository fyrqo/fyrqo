/**
 * Handlers that are JavaScript beside a Rust server (RFC 0046 §4), their own side: the request and the context they
 * get, and what of it the program hears. `crates/fyrqo-server/tests/beside_route.rs` runs them with the server.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { noteResponses, standardText } from '#config/made'
import type { RequestContext } from '#router'
import type { Handlers } from '#serve/beside-route'
import { endSessions, error, json, notFound, redirect, revalidateTag } from '#server'
import { tellWorkers, waitUntil } from '#server/cache'
import { Asked, Later, TO, type Told, TRACE } from './beside-program.ts'

// `besideRoutes` sends what is revalidated to the program, for the whole process: the other tests have none.
afterAll(() => tellWorkers(undefined))

const ID = 'src/routes/desk/+server.ts#GET'
type Handler = (ctx: RequestContext, input: never) => unknown
type Replies = (what: string, args: unknown[]) => unknown

const ask = (handler: Handler, told: Told = {}, replies?: Replies): Asked =>
  new Asked({ [ID]: handler } satisfies Handlers, ID, told, replies)

/** What the program was told or asked, without the end. */
const did = ({ done }: Asked): unknown[][] => done.filter(([what]) => what !== 'over')

const SESSION = { id: 's1', isNew: false, data: { user: 'ann', items: ['a'] }, signedIn: 5 }

describe('the request', () => {
  test('has its address, method and headers, and the context what the program found', async () => {
    const call = ask(
      ({ request, url, path, params, locale, route, search, nonce }) =>
        json({
          ...{ asked: request.url, method: request.method, a: request.headers.get('a') },
          ...{ host: url.host, path, params, locale, route, search, nonce },
        }),
      { url: 'http://acme.test/x?q=1', headers: { a: 'ü'.normalize() }, params: { id: '7' } },
    )
    const { status, body } = await call.answered()
    expect(status).toBe(200)
    expect(JSON.parse(body ?? '')).toEqual({
      ...{ asked: 'http://acme.test/x?q=1', method: 'GET', a: 'ü', host: 'acme.test', path: '/x' },
      ...{ params: { id: '7' }, locale: 'en', route: { id: '/desk' }, search: { q: '1' } },
    })
    await call.ended()
  })

  test('its platform is what the program knows of the visitor', async () => {
    const call = ask(({ platform, tls }) => json([platform, tls?.peer ?? null]))
    const [platform] = JSON.parse((await call.answered()).body ?? '')
    expect(platform).toMatchObject({
      ...{ host: 'bun', clientAddress: '192.0.2.1', requestId: 'request-1', trace: TRACE },
    })
  })

  test('its body comes when the handler reads it, piece by piece', async () => {
    const call = ask(
      async ({ request }) => {
        if (request.headers.get('a') === null) return json(null)
        const seen: string[] = []
        const text = new TextDecoder()
        for await (const piece of request.body ?? []) seen.push(text.decode(piece))
        return json(seen)
      },
      { method: 'POST', body: 'unread', headers: { a: '1' } },
    )
    for (const piece of ['one', 'two', undefined]) {
      const pulled = call.done.length
      await call.until(() => call.done.length > pulled || call.done.at(-1)?.[0] === 'pull')
      call.done.length = 0
      call.piece(piece)
    }
    expect((await call.answered()).body).toBe('["one","two"]')
  })

  test('a body that nobody reads is not asked for', async () => {
    const call = await ask(() => json(1), { method: 'POST', body: 'unread' }).ended()
    expect(did(call)).toEqual([])
  })

  test('a body that the program refuses fails the read with that error', async () => {
    const call = ask(async ({ request }) => json(await request.text()), {
      method: 'POST',
      body: 'unread',
    })
    await call.until(() => call.done.length > 0)
    call.send((out) => {
      out.byte(TO.BROKEN)
      out.byte(2)
      out.whole({ status: 413, message: 'Too large' })
    })
    expect(await call.answered()).toEqual({
      how: 'thrown',
      value: { status: 413, message: 'Too large' },
    })
  })

  test('one that `route()` has read is used, and its input is there', async () => {
    const call = ask(
      ({ request }, input: { body: unknown }) => json([request.bodyUsed, input.body]),
      { method: 'POST', body: 'read', input: { body: { a: 1 } } },
    )
    expect((await call.answered()).body).toBe('[true,{"a":1}]')
  })

  test('is aborted when the visitor leaves, and what stops for it is no error', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const call = ask(
        ({ request }) =>
          new Promise((_, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason))
          }),
      )
      call.send((out) => {
        out.byte(TO.UNWANTED)
        out.byte(1)
      })
      expect(await call.answered()).toMatchObject({ how: 'failed', value: { name: 'AbortError' } })
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })
})

describe('the answer', () => {
  const answer = (handler: Handler, told?: Told) => ask(handler, told).answered()

  test('is a response with its headers in order and its body', async () => {
    const headers = new Headers({ 'x-b': '1', 'content-type': 'a/b' })
    headers.append('set-cookie', 'a=1')
    headers.append('set-cookie', 'b=2')
    expect(await answer(() => new Response('text', { status: 299, headers }))).toEqual({
      ...{ how: 'response', status: 299, bits: 4, body: 'text' },
      headers: [...headers],
    })
    expect(await answer(() => new Response(null, { status: 204 }))).toMatchObject({
      ...{ status: 204, bits: 0, body: '' },
    })
  })

  test('says that it was thrown, or that its data is at hand', async () => {
    const thrown = answer(() => {
      throw redirect('/a')
    })
    expect(await thrown).toMatchObject({ status: 303, bits: 1, headers: [['location', '/a']] })
    expect(await answer(() => json({ a: 1 }))).toMatchObject({ bits: 6, body: '{"a":1}' })
  })

  test('is an error with its status, returned or thrown', async () => {
    const taken = { how: 'thrown', value: { status: 409, message: 'taken' } }
    expect(await answer(() => error(409, 'taken'))).toEqual(taken)
    expect(await answer(() => Promise.reject(error(409, 'taken')))).toEqual(taken)
    expect(await answer(() => notFound())).toMatchObject({ value: { status: 404 } })
  })

  test('is another error by its name and message, with its stack in the log alone', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const failed = await answer(() => {
        throw new RangeError('no')
      })
      expect(failed).toEqual({ how: 'failed', value: { name: 'RangeError', message: 'no' } })
      expect(String(log.mock.calls[0]?.[0])).toContain('GET() failed')
      expect(await answer(() => 5)).toMatchObject({ how: 'failed' })
    } finally {
      log.mockRestore()
    }
  })

  test('is data where the app has codecs, and for a loader', async () => {
    expect(await answer(() => [1], { codecs: true })).toEqual({ how: 'value', value: [1] })
    const data = answer(() => ({ a: undefined }), { endpoint: false })
    expect(await data).toEqual({ how: 'value', value: { a: undefined } })
    const moved = answer(() => redirect('/a'), { endpoint: false })
    expect(await moved).toMatchObject({ how: 'response', status: 303, bits: 1 })
  })

  test('data that is no plain data says where', async () => {
    const failed = await answer(() => ({ at: [new Date()] }), { endpoint: false })
    expect(failed.how).toBe('failed')
    expect(JSON.stringify(failed.value)).toContain('GET() returned a Date at .at[0]')
  })

  test('promises in the data settle later', async () => {
    const call = ask(
      () => ({
        now: 1,
        soon: Bun.sleep(5).then(() => 'two'),
        no: Promise.reject(error(403, 'No')),
      }),
      { endpoint: false },
    )
    const { value } = await call.answered()
    expect(value).toEqual({ now: 1, soon: new Later(1), no: new Later(2) })
    expect(did(await call.ended())).toEqual([
      ['settled', 2, 'thrown', { status: 403, message: 'No' }],
      ['settled', 1, 'value', 'two'],
    ])
  })
})

test('a text has its type, and a large body its length, however the response is made', async () => {
  const { Response: before } = globalThis
  noteResponses(standardText)
  try {
    class Own extends Response {}
    // In small letters where another test of this process has loaded the Bun host on Bun 1.4 (`bun-responses.ts`).
    const text = ['content-type', expect.stringMatching(/^text\/plain;charset=utf-8$/i)]
    const answer = (handler: Handler) => ask(handler).answered()
    expect(await answer(() => new Own('a', { headers: { b: '1' } }))).toMatchObject({
      ...{ bits: 4, body: 'a', headers: [['b', '1'], text] },
    })
    expect(await answer(() => new Response(new Uint8Array([97])))).toMatchObject({ headers: [] })
    expect(Response.json(1)).toBeInstanceOf(Response)
    expect(await answer(() => Response.json(1))).toMatchObject({ bits: 4, body: '1' })
    // 24: it follows piece by piece, and all of it is there.
    expect(await answer(() => new Response('x'.repeat(2 ** 21)))).toMatchObject({ bits: 24 })
    const file = await answer(() => new Response(new Blob(['x'.repeat(2 ** 21)])))
    // 40: its length goes with the body, and is no header that another body could get.
    expect(file).toMatchObject({ bits: 40, length: 2 ** 21, headers: [] })
  } finally {
    globalThis.Response = before
  }
})

describe('a body that is a stream', () => {
  const stream = (pull: (n: number) => string | undefined, cancel?: (why: unknown) => void) => {
    let n = 0
    return new ReadableStream({
      async pull(controller) {
        await Bun.sleep(1)
        const piece = pull(n++)
        if (piece === undefined) controller.close()
        else controller.enqueue(new TextEncoder().encode(piece))
      },
      cancel: (why) => cancel?.(why),
    })
  }

  test('goes piece by piece, as it is made', async () => {
    const call = ask(() => new Response(stream((n) => ['a', 'b'][n])))
    expect(await call.answered()).toMatchObject({ bits: 8, body: '' })
    await call.ended()
    expect(call.pieces).toEqual(['a', 'b'])
    expect(did(call)).toEqual([['end']])
  })

  test('waits when the program has not read it', async () => {
    const block = 'x'.repeat(64 * 1024)
    const call = ask(() => new Response(stream((n) => (n < 6 ? block : undefined))))
    await call.until(() => call.pieces.length === 4)
    await Bun.sleep(20)
    expect(call.pieces.length).toBe(4)
    call.send((out) => {
      out.byte(TO.READ)
      out.length(2 * block.length)
    })
    await call.ended()
    expect(call.pieces.length).toBe(6)
  })

  test('is cancelled when nobody wants it', async () => {
    let why: unknown
    const call = ask(
      () =>
        new Response(
          stream(
            () => 'a',
            (reason) => {
              why = reason
            },
          ),
        ),
    )
    await call.until(() => call.pieces.length > 1)
    call.send((out) => {
      out.byte(TO.UNWANTED)
      out.byte(1)
    })
    await call.ended()
    expect(why).toMatchObject({ name: 'AbortError' })
    expect(did(call)).toEqual([])
  })

  test('that fails tells why', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const broken = stream((n) => {
        if (n === 1) throw new Error('broke')
        return 'a'
      })
      const call = await ask(() => new Response(broken)).ended()
      expect(did(call)).toEqual([['broken', { name: 'Error', message: 'broke' }]])
    } finally {
      log.mockRestore()
    }
  })
})

describe('what the handler does with its context', () => {
  /** What the program hears when `handler` runs. */
  const told = async (handler: Handler, more?: Told, replies?: Replies) =>
    did(
      await ask(
        async (ctx, input) => (await handler(ctx, input)) ?? json(1),
        more,
        replies,
      ).ended(),
    )

  test('headers and cookies go to the program in order', async () => {
    const heard = await told(
      (ctx) => {
        ctx.setHeader('X-A', 'one')
        ctx.cookies.set('a', '1')
        return json([ctx.cookies.get('a'), ctx.cookies.get('b'), ctx.cookies.get('c')])
      },
      { headers: { cookie: 'b=2; c=3' }, cookies: ['c=4; Path=/'] },
    )
    expect(heard).toEqual([
      ['do', 'header', 'x-a', 'one'],
      ['do', 'header', 'set-cookie', expect.stringMatching(/^a=1; /)],
      ['do', 'cookies'],
    ])
  })

  test('its session is the program’s: what is set, deleted and changed in place', async () => {
    const heard = await told(
      (ctx) => {
        const { session } = ctx
        const items = session.get('items')
        if (Array.isArray(items)) items.push('b')
        session.set('at', new Date(0))
        session.delete('user')
        return json([session.id, session.isNew, session.has('user'), session.get('items')])
      },
      { session: SESSION },
    )
    expect(heard).toEqual([
      ['do', 'session'],
      ['do', 'set', 'at', '1970-01-01T00:00:00.000Z'],
      ['do', 'delete', 'user'],
      ['do', 'put', 'items', ['a', 'b']],
    ])
  })

  test('a new id and an end of the session', async () => {
    const call = ask(
      async ({ session }) => {
        await session.regenerate({ owner: 'ann' })
        const { id } = session
        session.destroy()
        return json([id, session.has('user'), session.id === id])
      },
      { session: SESSION },
      () => ({ ...SESSION, id: 's2', alone: false }),
    )
    expect((await call.answered()).body).toBe('["s2",false,false]')
    expect(did(call)).toMatchObject([
      ['do', 'session'],
      ['ask', 'regenerate', { owner: 'ann' }],
      ['do', 'destroy', undefined, expect.any(String)],
    ])
  })

  test('an app without sessions, and one whose session was not read, say so', async () => {
    const said = async (session?: string) =>
      (await ask(({ session }) => json(textOf(() => session.get('a'))), { session }).answered())
        .body
    expect(await said()).toContain('needs the sessions plugin')
    expect(await said('the store failed')).toContain('the store failed')
  })

  test('locals come and go back when they are new, other or gone', async () => {
    const heard = await told(
      ({ locals }) => {
        locals.list = [...listOf(locals.list), 2]
        locals.fresh = { a: 1 }
        delete locals.old
      },
      { locals: { list: [1], old: 1, same: { a: 1 } } },
    )
    expect(heard).toEqual([
      ['do', 'local', 'list', [1, 2]],
      ['do', 'local', 'fresh', { a: 1 }],
      ['do', 'forget', 'old'],
    ])
  })

  test('a local that can’t cross fails by its name, in either direction', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const back = await ask(({ locals }) => {
        locals.made = new Map()
        return json(1)
      }).answered()
      expect(JSON.stringify(back.value)).toContain('ctx.locals.made is a Map')
      const locals = { made: () => 'a rendered element' }
      const read = await ask((ctx) => json(ctx.locals.made), { locals }).answered()
      expect(JSON.stringify(read.value)).toContain('ctx.locals.made: it is a rendered element')
      // One that it does not touch stays where it is.
      expect(await told(() => {}, { locals })).toEqual([])
    } finally {
      log.mockRestore()
    }
  })

  test('stores are asked, with what JSON keeps', async () => {
    const seen: unknown[] = []
    const call = await ask(
      async ({ kv, kvs, db, dbs, jobs }) => {
        seen.push(await kv.get('a'))
        await kv.set('a', { at: new Date(0), no: undefined }, { ttl: 5 })
        await kvs.other?.delete('b')
        seen.push(db.dialect, await db.query('select ?', [1]))
        await dbs.more?.run('delete')
        await jobs.send('mail', { a: 1 })
        return json(1)
      },
      { dialects: { '': 'sqlite' } },
      (what) => (what === 'db.query' ? [{ n: 1 }] : 'kept'),
    ).ended()
    expect(seen).toEqual(['kept', 'sqlite', [{ n: 1 }]])
    expect(did(call)).toEqual([
      ['ask', 'kv.get', undefined, 'a'],
      ['ask', 'kv.set', undefined, 'a', { at: '1970-01-01T00:00:00.000Z' }, { ttl: 5 }],
      ['ask', 'kv.delete', 'other', 'b'],
      ['ask', 'db.query', undefined, 'select ?', [1]],
      ['ask', 'db.run', 'more', 'delete', []],
      ['ask', 'jobs.send', 'mail', { a: 1 }, undefined],
    ])
  })

  test('an error of a store is the handler’s to catch', async () => {
    const call = ask(
      ({ kv }) => kv.get('a').then(json, (e: Error) => json([e.name, e.message])),
      {},
      () => {
        throw new Error('away')
      },
    )
    expect((await call.answered()).body).toBe('["TypeError","away"]')
  })

  test('a transaction is refused by name', async () => {
    const said = await ask(({ db }) => json(textOf(() => db.transaction))).answered()
    expect(said.body).toContain('ctx.db.transaction: a transaction holds the connection')
  })

  test('functions without the context reach the program of their own request', async () => {
    const heard = await told(async (ctx) => {
      await revalidateTag('news')
      await endSessions(ctx, 'ann')
    })
    expect(heard).toEqual([
      ['ask', 'revalidateTag', 'news'],
      ['ask', 'endSessions', 'ann'],
    ])
  })

  test('deferred work goes on after the answer, and may still ask', async () => {
    const call = ask((ctx) => {
      ctx.defer(async () => {
        await Bun.sleep(5)
        await ctx.kv.set('later', 1)
      })
      return json(1)
    })
    await call.answered()
    expect(call.over).toBe(false)
    expect(did(await call.ended())).toEqual([
      ['defer', 1],
      ['ask', 'kv.set', undefined, 'later', 1, undefined],
      ['settled', 1, 'value', undefined],
    ])
  })

  test('after its end the context says that the request is over', async () => {
    let late: RequestContext | undefined
    await ask((ctx) => {
      late = ctx
      return json(1)
    }).ended()
    expect(textOf(() => late?.setHeader('a', 'b'))).toContain('the request is over')
  })
})

test('a handler that the build has not, and a frame for a call that is over', async () => {
  const log = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const call = await new Asked({}, ID, {}).ended()
    expect(JSON.stringify(call.answer)).toContain('The build has no JavaScript for')
    const frames = call.done.length
    call.send((out) => {
      out.byte(TO.READ)
      out.length(1)
    })
    expect(call.done.length).toBe(frames)
  } finally {
    log.mockRestore()
  }
})

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** What `run` gives or throws, as text. */
function textOf(run: () => unknown): string {
  try {
    return String(run())
  } catch (e) {
    return String(e)
  }
}

describe('the log, when a visitor leaves while the handler works', () => {
  let logged: ReturnType<typeof spyOn<Console, 'error'>>
  beforeEach(() => {
    logged = spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => logged.mockRestore())

  const breaksOff = (call: Asked, name = 'AbortError', message = 'The connection was closed.') =>
    call.send((out) => {
      out.byte(TO.BROKEN)
      out.byte(3)
      out.whole({ name, message })
    })
  /** The program says that nobody waits, and that they have left. */
  const left = (call: Asked): void =>
    call.send((out) => {
      out.byte(TO.UNWANTED)
      out.byte(1)
    })
  /** The body breaks off first: the two frames come one after the other. */
  const leaves = async (call: Asked): Promise<void> => {
    breaksOff(call)
    await Bun.sleep(2)
    left(call)
  }
  const pulls = (call: Asked) => call.until(() => call.done.some(([what]) => what === 'pull'))
  const POST = { method: 'POST', body: 'unread' } as const

  test('says nothing of a handler that reads the body', async () => {
    let aborted = false
    const call = ask(async ({ request }) => {
      await Bun.sleep(1)
      await request.text().finally(() => {
        aborted = request.signal.aborted
      })
      return new Response('never')
    }, POST)
    await pulls(call)
    await leaves(call)
    await call.ended()
    expect(call.answer?.value).toEqual({
      name: 'AbortError',
      message: 'The connection was closed.',
    })
    // As on the TypeScript server: who sees the body break off sees that the visitor has left.
    expect(aborted).toBe(true)
    expect(logged).not.toHaveBeenCalled()
  })

  test('says nothing of a body that is read after they left, work beside the answer or the answer itself', async () => {
    const late = ask(async ({ request }) => {
      await Bun.sleep(20)
      return new Response(await request.text())
    }, POST)
    left(late)
    await pulls(late)
    breaksOff(late)
    const beside = ask((ctx) => {
      const text = ctx.request.text()
      ctx.defer(text)
      waitUntil(ctx.platform, text)
      return new Response('now')
    }, POST)
    await pulls(beside)
    await leaves(beside)
    const echo = ask(({ request }) => new Response(request.body), POST)
    await pulls(echo)
    await leaves(echo)
    for (const call of [late, beside, echo]) await call.ended()
    expect(logged).not.toHaveBeenCalled()
  })

  test('has an error of the handler, and a body that fails for another reason', async () => {
    const fails = ask(async ({ request }) => {
      await request.text().catch(() => {})
      throw new RangeError('of the app')
    }, POST)
    await pulls(fails)
    await leaves(fails)
    await fails.ended()
    expect(logged).toHaveBeenCalledTimes(1)
    expect(Bun.inspect(logged.mock.calls[0])).toContain('of the app')

    const lost = ask(async ({ request }) => new Response(await request.text()), POST)
    await pulls(lost)
    breaksOff(lost, 'Error', 'the disk is full')
    await lost.ended()
    expect(logged).toHaveBeenCalledTimes(2)
  })
})

describe('a visitor that leaves while the JavaScript waits', () => {
  const left = (out: { byte(value: number): void }): void => {
    out.byte(TO.UNWANTED)
    out.byte(1)
  }
  test('for room to send more of its answer', async () => {
    let made = 0
    const body = () =>
      new ReadableStream({
        pull(controller) {
          made++
          controller.enqueue(new Uint8Array(100_000))
        },
      })
    const call = ask(() => new Response(body()))
    await call.answered()
    await Bun.sleep(20)
    // More than fits on the way is not made, and nothing goes on until somebody reads.
    const before = made
    await Bun.sleep(20)
    expect(made).toBe(before)
    expect(call.over).toBe(false)
    call.send(left)
    await call.ended()
  })

  test('for the next piece of the request, which breaks off', async () => {
    const call = ask(async ({ request }) => new Response(await request.text()), {
      method: 'POST',
      body: 'unread',
    })
    await call.until(() => call.done.some(([what]) => what === 'pull'))
    call.send(left)
    call.send((out) => {
      out.byte(TO.BROKEN)
      out.byte(3)
      out.whole({ name: 'AbortError', message: 'The connection was closed.' })
    })
    await call.ended()
  })

  test('for a piece that it has cancelled itself', async () => {
    const call = ask(
      async ({ request }) => {
        const reader = request.body?.getReader()
        const read = reader?.read()
        await Bun.sleep(1)
        await reader?.cancel()
        return new Response(String((await read)?.done))
      },
      { method: 'POST', body: 'unread' },
    )
    expect((await call.answered()).body).toBe('true')
    // What was on its way comes to nobody.
    call.piece('late')
    call.piece()
    await call.ended()
  })
})
