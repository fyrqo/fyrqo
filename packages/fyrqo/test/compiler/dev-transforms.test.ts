import { expect, test } from 'bun:test'
import { DevTransforms } from '../../src/compiler/dev-transforms.ts'
import { type CompileMode, compile } from '../../src/compiler/transform.ts'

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

test('a new answer about an imported hook compiles its callers again', () => {
  const cache = new DevTransforms()
  const code = "import { useCart } from './cart'\nexport const Cart = () => <p>{useCart().n}</p>"
  const rebuild = (reactive: boolean) =>
    cache.begin('ssr')(code, path, { mode: 'ssr', reactive: () => reactive })
  const first = rebuild(false)
  expect(first.islands).toEqual([])
  expect(rebuild(false)).toBe(first)
  const live = rebuild(true)
  expect(live.islands).toEqual(['Cart'])
  expect(rebuild(true)).toBe(live)
  expect(rebuild(false).islands).toEqual([])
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

test('only a live browser island remembers direct signals with stable slots, including aliases', () => {
  const code = `import {signal as local} from 'fyrqo'
const outside = local(3)
export const Card = () => {
  const count = local(0)
  const task = () => {const hidden = local(4); return hidden}
  return <button onClick={()=>count.value++}>Count {count.value}</button>
}`
  const cache = new DevTransforms()
  const compiled = (source: string) => cache.begin('dom')(source, path, { mode: 'dom' }).code
  const slot = (source: string) => compiled(source).match(/"count:[\w]+"/)?.[0]
  expect(slot(code)).toBeDefined()
  expect(slot(code.replace('Count', 'Label'))).toBe(slot(code))
  expect(slot(code.replace('local(0)', 'local(2)'))).not.toBe(slot(code))
  expect(compiled(code)).not.toContain('"hidden:')
  expect(compiled(code)).not.toContain('"outside:')
  expect(cache.begin('ssr')(code, path, { mode: 'ssr' }).code).not.toContain('fyrqo.dev.signals')
  expect(compile(code, path, { mode: 'dom' }).code).not.toContain('fyrqo.dev.signals')
})

test('dev transforms preserve source lines following server-only declarations and multiline JSX', () => {
  const source = `import {signal} from 'fyrqo'
export function loader() {
  return 'private'
}
export function Card() {
  const count = signal(1)
  const body = <div>
   <p>{count.value}</p>
  </div>
  throw Error('probe')
}`
  const modes: CompileMode[] = ['dom', 'ssr']
  for (const mode of modes) {
    const transformed = new DevTransforms().begin(mode)(source, '+page.tsx', { mode })
    if (mode === 'dom') expect(transformed.code).not.toContain('private')
    expect(transformed.code.split('\n').findIndex((line) => line.includes('probe'))).toBe(9)
  }
})
