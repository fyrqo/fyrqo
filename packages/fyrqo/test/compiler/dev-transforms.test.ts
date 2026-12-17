import { expect, test } from 'bun:test'
import { DevTransforms } from '../../src/compiler/dev-transforms.ts'

const path = '/src/Counter.tsx'
const source = 'export const Counter = () => <button onClick={() => {}}>Count</button>'

test('only the latest graph is retained, with independent SSR and browser transforms', () => {
  const cache = new DevTransforms()
  const ssr = cache.begin('ssr')
  const first = ssr(source, path, { mode: 'ssr' })
  const other = ssr(source, '/src/Other.tsx', { mode: 'ssr' })
  const client = cache.begin('dom')(source, path, { mode: 'dom' })
  expect(client.code).not.toBe(first.code)
  const second = cache.begin('ssr')
  expect(second(source, path, { mode: 'ssr' })).toBe(first)
  expect(cache.begin('dom')(source, path, { mode: 'dom' })).toBe(client)
  const third = cache.begin('ssr')
  expect(third(source, '/src/Other.tsx', { mode: 'ssr' })).not.toBe(other)
  expect(third(source.replace('Count</', 'Total</'), path, { mode: 'ssr' }).code).toContain('Total')
})

test('public definitions, diagnostics and island discovery survive incremental rebuilds', () => {
  const cache = new DevTransforms()
  const code =
    'export const Counter = () => <button onClick={() => {}}>{import.meta.env.PUBLIC_NAME}{process.env.PRIVATE_KEY}</button>'
  const render = (value: string) =>
    cache.begin('dom')(code, path, {
      mode: 'dom',
      env: { publicPrefix: 'PUBLIC_', values: { PUBLIC_NAME: value } },
    })
  const first = render('before')
  expect(render('before')).toBe(first)
  const changed = render('after')
  expect(changed.code).toContain('after')
  expect(changed.code).not.toContain('before')
  expect(changed.islands).toEqual(['Counter'])
  expect(changed.serverEnv).toEqual(first.serverEnv)
  expect(changed.serverEnv?.length).toBeGreaterThan(0)
})
