import { describe, expect, test } from 'bun:test'
import './setup.ts'

describe('test DOM globals', () => {
  test('a Request can carry FormData: server tests share this process', async () => {
    const form = new FormData()
    form.set('name', 'ada')
    const request = new Request('http://localhost/x', { method: 'POST', body: form })
    expect(request.headers.get('content-type')).toStartWith('multipart/form-data; boundary=')
    expect((await request.formData()).get('name')).toBe('ada')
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
