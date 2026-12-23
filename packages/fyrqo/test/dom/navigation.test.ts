import './setup.ts'
import { describe, expect, spyOn, test } from 'bun:test'
import { createRoot } from '#core'
import {
  afterNavigate,
  beforeNavigate,
  closeLayers,
  dropPrefetched,
  historyLayer,
  navigate,
  navigation,
  refresh,
  shared,
  useNavigation,
} from '../../src/dom/navigation.ts'

describe('navigation (document mode)', () => {
  test('state starts idle; useNavigation returns the shared signals', () => {
    expect(navigation.state.value).toBe('idle')
    expect(useNavigation()).toBe(navigation)
  })

  test('guards and hooks register, and unregister with their owner', () => {
    const off = beforeNavigate(() => true)
    expect(shared.before.size).toBe(1)
    off()
    expect(shared.before.size).toBe(0)
    createRoot((dispose) => {
      afterNavigate(() => {})
      expect(shared.after.size).toBe(1)
      dispose()
    })
    expect(shared.after.size).toBe(0)
  })

  test('historyLayer: back closes the overlay; closing it otherwise steps back', () => {
    let closed = 0
    shared.layers.length = 0 // other test files may share this global
    shared.stepping = 0
    history.replaceState({ fyrqoIndex: 4, kept: 'yes' }, '')
    const release = historyLayer(() => closed++)
    // Its own entry: one further than the page's (the router counts entries), with the page's state.
    expect(history.state).toEqual({ fyrqoIndex: 5, fyrqoLayer: 1, kept: 'yes' })
    // Back to an entry below the layer closes it.
    expect(closeLayers(null)).toBe(true)
    expect(closed).toBe(1)
    release() // already closed by back: nothing more to do
    expect(closeLayers(null)).toBe(false)
    // Closed by the UI: the layer is dropped.
    const release2 = historyLayer(() => closed++)
    release2()
    release2()
    expect(shared.layers.length).toBe(0)
    expect(closed).toBe(1)
  })

  test('historyLayer: an overlay opened while a closed one steps back keeps its entry (menu item opens a dialog)', () => {
    shared.layers.length = 0
    shared.stepping = 0
    let dialogClosed = 0
    // Browsers traverse history later; hold the step back the way they do.
    const back = history.back
    let steps = 0
    history.back = () => {
      steps++
    }
    const closeMenu = historyLayer(() => {})
    closeMenu()
    history.back = back
    expect(steps).toBe(1)
    expect(shared.stepping).toBe(1)
    historyLayer(() => dialogClosed++)
    // The step back arrives: it is ours, so the dialog stays open and gets its entry now.
    expect(closeLayers(null)).toBe(true)
    expect(dialogClosed).toBe(0)
    expect((history.state as { fyrqoLayer?: number }).fyrqoLayer).toBe(1)
    // A real back press closes it.
    expect(closeLayers(null)).toBe(true)
    expect(dialogClosed).toBe(1)
  })

  test('refresh() without the router loads the page again, also at a place in it, and sends no form again', async () => {
    const steps: unknown[] = []
    const reload = spyOn(location, 'reload').mockImplementation(() => void steps.push('reload'))
    const { pathname, search } = location
    history.replaceState({ own: 1 }, '', '#place')
    const { replaceState } = history
    // An entry that a posted form made is one to ask for again once it is written anew.
    history.replaceState = (state, title, url) => {
      steps.push([state, String(url)])
      replaceState.call(history, state, title, url)
    }
    try {
      await refresh()
      expect(steps).toEqual([[{ own: 1 }, location.href], 'reload'])
      expect(location.hash).toBe('#place')
    } finally {
      reload.mockRestore()
      history.replaceState = replaceState
      history.replaceState(null, '', pathname + search)
    }
  })

  test('dropPrefetched() without the router: the browser holds the pages, nothing to do here', () => {
    const { drop } = shared
    delete shared.drop
    try {
      expect(dropPrefetched).not.toThrow()
    } finally {
      if (drop) shared.drop = drop
    }
  })

  test('navigate() uses the router when present, else a normal page load', async () => {
    const calls: unknown[] = []
    shared.go = async (href, options) => {
      calls.push([href, options.type, options.replace])
    }
    await navigate('/x', { replace: true })
    expect(calls).toEqual([['/x', 'code', true]])
    delete shared.go
  })
})
