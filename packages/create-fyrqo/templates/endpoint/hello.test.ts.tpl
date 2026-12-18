import { expect, test } from 'bun:test'
{{imports}}import { loadApp, testClient } from 'fyrqo/test'

test('GET {{id}}', async () => {
  await using app = await loadApp({{service}})
  const api = testClient{{client}}(app)
  const answer = await api.get('{{id}}')
  expect(answer.message).toBeTruthy()
}, {{timeout}})
