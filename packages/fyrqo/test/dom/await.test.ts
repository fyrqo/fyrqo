import './setup.ts'
import { expect, test } from 'bun:test'
import { Await, ErrorBoundary, Signal, Suspense } from '#core'
import { render } from '../../src/dom/runtime.ts'

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

test('Await in the browser: fallback, then the value; a new promise starts over', async () => {
  const el = document.createElement('div')
  let resolve = (_: string): void => {}
  const value = new Signal<Promise<string> | string>(
    new Promise<string>((r) => {
      resolve = r
    }),
  )
  render(
    () =>
      Suspense({
        get children() {
          return Await({
            get value() {
              return value.value
            },
            fallback: 'loading',
            children: (v: string) => `got ${v}`,
          })
        },
      }),
    el,
  )
  expect(el.textContent).toBe('loading')
  resolve('data')
  await tick()
  expect(el.textContent).toBe('got data')
  value.value = 'plain'
  expect(el.textContent).toBe('got plain')
})

test('Await in the browser: rejections go to `error`, else to the ErrorBoundary', async () => {
  const el = document.createElement('div')
  const failing = Promise.reject(new Error('nope'))
  failing.catch(() => {})
  render(
    () => [
      Await({ value: failing, error: (e) => `[${(e as Error).message}]`, children: () => 'x' }),
      ErrorBoundary({
        fallback: (e) => `{${(e as Error).message}}`,
        get children() {
          return Await({ value: failing, children: () => 'x' })
        },
      }),
    ],
    el,
  )
  await tick()
  await tick()
  expect(el.textContent).toBe('[nope]{nope}')
})
