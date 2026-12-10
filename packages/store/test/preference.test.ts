import '../../dom/test/setup.ts'
import { describe, expect, test } from 'bun:test'
import { runInScope } from '@fyrqo/core'
import { declaredPreferences, preference } from '../src/index.ts'

const KEY = 'fyrqo:prefs'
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
    const data = new Map<unknown, unknown>([[Symbol.for('fyrqo.prefs'), { fontSize: 'l' }]])
    expect(runInScope({ data }, () => size.value)).toBe('l')
    expect(runInScope({ data: new Map([[Symbol.for('fyrqo.prefs'), {}]]) }, () => size.value)).toBe(
      's',
    )
    // Not set while rendering.
    runInScope({ data }, () => {
      size.value = 'l'
    })
    expect(size.peek()).toBe('s')
  })
})
