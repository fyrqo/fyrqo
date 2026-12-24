import '../dom/setup.ts'
import { describe, expect, test } from 'bun:test'
import { PREFERENCES_STORAGE_KEY } from '#config/defaults'
import { PREFS_KEY } from '#config/keys'
import { deserialize } from '#config/serial'
import { runInScope, signal } from '#core'
import { declaredPreferences, defineStore, preference, useStore } from '../../src/store/index.ts'

const KEY = PREFERENCES_STORAGE_KEY
const root = document.documentElement

describe('preference', () => {
  test('starts from the rendered <html> attribute, then from this tab’s last choice', () => {
    root.setAttribute('data-text-size', 'large')
    const size = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
    expect(size.value).toBe('large')
    root.removeAttribute('data-text-size')
    localStorage.setItem(KEY, JSON.stringify({ density: 'compact' }))
    const density = preference('density', {
      values: ['comfy', 'compact'],
      default: 'comfy',
      attribute: 'data-d',
    })
    expect(density.value).toBe('compact')
    // The page came without it: what CSS shows and what the signal says are the same from here on.
    expect(root.getAttribute('data-d')).toBe('compact')
    expect(declaredPreferences().map((p) => [p.name, p.attribute, p.default])).toEqual([
      ['textSize', 'data-text-size', 'normal'],
      ['density', 'data-d', 'comfy'],
    ])
  })

  test('setting it updates <html>, localStorage and the cookie; unknown values are ignored', () => {
    localStorage.removeItem(KEY)
    const motion = preference('motion', { values: ['full', 'reduced'], default: 'full' })
    expect(motion.value).toBe('full')
    motion.value = 'reduced'
    expect(motion.value).toBe('reduced')
    expect(root.getAttribute('data-motion')).toBe('reduced')
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}')).toEqual({ motion: 'reduced' })
    expect(document.cookie).toContain('fyrqo-prefs=motion%3Dreduced')
    ;(motion as { value: string }).value = 'wild'
    expect(motion.peek()).toBe('reduced')
  })

  test('a cleared preference record does not break initial reads or writes', () => {
    localStorage.setItem(KEY, 'null')
    const choice = preference('choice', { values: ['a', 'b'], default: 'a' })
    expect(choice.value).toBe('a')
    choice.value = 'b'
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}')).toEqual({ choice: 'b' })
  })

  test('another tab’s change arrives through storage', () => {
    localStorage.removeItem(KEY)
    const theme = preference('contrast', { values: ['normal', 'more'], default: 'normal' })
    localStorage.setItem(KEY, JSON.stringify({ contrast: 'more' }))
    dispatchEvent(new StorageEvent('storage', { key: KEY }))
    expect(theme.value).toBe('more')
    expect(root.getAttribute('data-contrast')).toBe('more')
    // Other keys and unknown values change nothing.
    dispatchEvent(new StorageEvent('storage', { key: 'other' }))
    localStorage.setItem(KEY, '{bad json')
    dispatchEvent(new StorageEvent('storage', { key: KEY }))
    expect(theme.value).toBe('more')
  })

  test('on the server, each request reads its own values', () => {
    const size = preference('fontSize', { values: ['s', 'l'], default: 's' })
    const data = new Map<unknown, unknown>([[PREFS_KEY, { fontSize: 'l' }]])
    expect(runInScope({ data }, () => size.value)).toBe('l')
    expect(runInScope({ data: new Map([[PREFS_KEY, {}]]) }, () => size.value)).toBe('s')
    // Not set while rendering.
    runInScope({ data }, () => {
      size.value = 'l'
    })
    expect(size.peek()).toBe('s')
  })
})

test('a persisted store cannot take the key preferences are kept under', async () => {
  localStorage.clear()
  const size = preference('fontSize', { values: ['normal', 'large'], default: 'normal' })
  size.value = 'large'
  // The persistence guide's own example of a store.
  const prefs = useStore(
    defineStore('prefs', () => ({ sidebar: signal('open') }), { persist: true }),
  )
  prefs.sidebar.value = 'closed'
  await new Promise((r) => setTimeout(r, 20))
  // The store saved, and the reader's preference is still where a static page's head script reads it.
  const savedStore = JSON.parse(localStorage.getItem('fyrqo:prefs') ?? '{}')
  expect([savedStore.v, savedStore.f, deserialize(savedStore.d)]).toEqual([
    1,
    1,
    { sidebar: 'closed' },
  ])
  expect(JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY) ?? '{}')).toEqual({
    fontSize: 'large',
  })
  // Stores save under `fyrqo:<id>`: the preferences' key is not one of those names, whatever the id.
  expect(PREFERENCES_STORAGE_KEY.startsWith('fyrqo:')).toBe(false)
})
