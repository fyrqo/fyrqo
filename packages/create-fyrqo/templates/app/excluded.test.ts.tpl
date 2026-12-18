import { expect, test } from 'bun:test'
import { loadApp, testClient } from 'fyrqo/test'

test('the route filter excludes {{id}}', async () => {
  await using app = await loadApp({{service}})
  const response = await testClient(app).fetch('{{id}}')
  expect(response.status).toBe(404)
}, {{timeout}})
