import { resolve } from 'node:path'
import { expect, test } from 'bun:test'
import { loadApp } from 'fyrqo/test'
import { greeting } from '../src/lib/api.ts'

test('the web client calls the API contract', async () => {
  await using app = await loadApp(resolve('../api'))
  const send = (input: RequestInfo | URL, init?: RequestInit) => app(new Request(input, init))
  const answer = await greeting('http://localhost', Object.assign(send, { preconnect() {} }))
  expect(answer.message).toBeTruthy()
}, 60_000)
