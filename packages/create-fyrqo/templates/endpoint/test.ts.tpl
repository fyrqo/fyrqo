test('{{verb}} {{id}}', async () => {
  const response = await {{verb}}(createContext({ method: '{{verb}}' }))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true })
})
