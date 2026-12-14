/**
 * The DOM runtime lets go of what is disposed (RFC 0017): rendered trees, with effects and listeners bound to a
 * signal that lives on, made and disposed many times over, leave the heap where it was. Islands taken out of the page
 * are in `loader.test.ts`, which sets the loader up.
 */
import './setup.ts'
import { describe, expect, test } from 'bun:test'
import { effect, signal } from '#core'
import { render } from '../../src/dom/runtime.ts'
import { growth, MAX_GROWTH } from '../core/leak.ts'

/** The signal every run reads, and how many effects ran when it last changed: none, once all are disposed. */
const shared = signal(0)
let ran = 0

/** Whether no effect of a run is left: changing the signal runs none. */
function noneLeft(): boolean {
  ran = 0
  shared.value++
  return ran === 0
}

describe('leaks (RFC 0017)', () => {
  test('trees rendered with effects and listeners, then disposed, leave nothing', async () => {
    // Into a host out of the document: happy-dom keeps some of every node put into a document and taken out
    // (an object or so, with no Fyrqo code at all), which is not what is measured here.
    const objects = await growth(() => {
      const host = document.createElement('div')
      const dispose = render(() => {
        const button = document.createElement('button')
        button.addEventListener('click', () => shared.value++)
        effect(() => {
          ran++
          button.textContent = String(shared.value)
        })
        return button
      }, host)
      dispose()
    })
    expect(objects).toBeLessThan(MAX_GROWTH)
    expect(noneLeft()).toBe(true)
  })
})
