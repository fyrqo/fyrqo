import { expect, test } from 'bun:test'
import { loadApp, testClient } from 'fyrqo/test'

test('the home page renders', async () => {
  await using app = await loadApp()
  const response = await testClient(app).fetch('/')
  expect(response.status).toBe(200)
  expect(await response.text()).toContain('<h1')
}, 60_000)
