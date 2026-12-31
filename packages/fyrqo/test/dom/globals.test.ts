import { describe, expect, test } from 'bun:test'
import { TIMERS } from './setup.ts'

describe('test DOM globals', () => {
  test('a Request can carry FormData: server tests share this process', async () => {
    const form = new FormData()
    form.set('name', 'ada')
    form.set('photo', new Blob(['bytes']), 'photo.txt')
    const request = new Request('http://localhost/x', { method: 'POST', body: form })
    expect(request.headers.get('content-type')).toStartWith('multipart/form-data; boundary=')
    const body = await request.formData()
    expect(body.get('name')).toBe('ada')
    const file = body.get('photo')
    expect(file).toBeInstanceOf(File)
    expect(file instanceof File && (await file.text())).toBe('bytes')
    expect(await new Response(new Blob(['bytes'])).text()).toBe('bytes')
  })

  test('timers are those of the runtime: one of a page has no `unref`, and none runs once its window is closed', () => {
    const names = [
      'setTimeout',
      'setInterval',
      'setImmediate',
      'clearTimeout',
      'queueMicrotask',
    ] as const
    expect(names.filter((name) => globalThis[name] !== TIMERS[name])).toEqual([])
  })

  test('a WebSocket names no page as its origin: a server of the test would refuse it', async () => {
    const origins: (string | null)[] = []
    await using server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request, srv) {
        origins.push(request.headers.get('origin'))
        return srv.upgrade(request) ? undefined : new Response('no', { status: 400 })
      },
      websocket: { message() {} },
    })
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/`)
    await new Promise((done) => {
      ws.onopen = done
    })
    ws.close()
    expect(origins).toEqual([null])
  })

  test('FormData built from a form reads its fields and the submitter', async () => {
    document.body.innerHTML =
      '<form><input name="q" value="signals"><button name="sort" value="new">Go</button></form>'
    const el = document.querySelector('form') as HTMLFormElement
    const data = new FormData(el, el.querySelector('button'))
    expect([...data]).toEqual([
      ['q', 'signals'],
      ['sort', 'new'],
    ])
    const request = new Request('http://localhost/x', { method: 'POST', body: data })
    expect((await request.formData()).get('q')).toBe('signals')
  })
})
