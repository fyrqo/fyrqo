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

/** Notes the steps asked of the browser instead of making them: a real one is made a moment later. */
const heldSteps = (): { asked: unknown[]; restore: () => void } => {
  const asked: unknown[] = []
  const go = spyOn(history, 'go').mockImplementation((delta) => void asked.push(delta))
  return { asked, restore: () => go.mockRestore() }
}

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
    // Back to an entry below the layer closes it. (The step is the visitor's: false.)
    expect(closeLayers(null)).toBe(false)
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
    const steps = heldSteps()
    const closeMenu = historyLayer(() => {})
    closeMenu()
    steps.restore()
    expect(steps.asked).toEqual([-1])
    expect(shared.stepping).toBe(1)
    historyLayer(() => dialogClosed++)
    // The step back arrives: it is ours, so the dialog stays open and gets its entry now.
    expect(closeLayers(null)).toBe(true)
    expect(dialogClosed).toBe(0)
    expect((history.state as { fyrqoLayer?: number }).fyrqoLayer).toBe(1)
    // A real back press closes it.
    expect(closeLayers(null)).toBe(false)
    expect(dialogClosed).toBe(1)
  })

  test('historyLayer: two overlays closed by one click are both stepped over', () => {
    shared.layers.length = 0
    history.replaceState({ fyrqoIndex: 1 }, '')
    const steps = heldSteps()
    const closeDrawer = historyLayer(() => {})
    const drawer = history.state
    const closeMenu = historyLayer(() => {})
    closeMenu()
    closeDrawer()
    expect(steps.asked).toEqual([-1])
    // The first step arrives at the drawer's entry, and the drawer is closed by then.
    history.replaceState(drawer, '')
    expect(closeLayers(drawer)).toBe(true)
    expect(steps.asked).toEqual([-1, -1])
    history.replaceState({ fyrqoIndex: 1 }, '')
    expect(closeLayers(history.state)).toBe(true)
    expect(steps.asked).toEqual([-1, -1])
    steps.restore()
  })

  test('historyLayer: with a frame in the page the entry stays, and the next overlay takes it over', () => {
    shared.layers.length = 0
    const { href } = location
    history.replaceState({ fyrqoIndex: 1 }, '')
    const steps = heldSteps()
    Object.defineProperty(window, 'length', { value: 1, configurable: true })
    try {
      historyLayer(() => {})()
      const { length, state } = history
      expect(state).toEqual({ fyrqoIndex: 2, fyrqoLayer: 1 })
      historyLayer(() => {})()
      expect([history.length, history.state]).toEqual([length, state])
      // With another address by now it is not one to take over: Back would lead to the old one.
      history.replaceState(state, '', '?sort=name')
      historyLayer(() => {})()
      expect([history.length, history.state]).toEqual([
        length + 1,
        { fyrqoIndex: 3, fyrqoLayer: 2 },
      ])
      expect(steps.asked).toEqual([])
    } finally {
      steps.restore()
      Reflect.deleteProperty(window, 'length')
      history.replaceState(null, '', href)
    }
  })

  test('historyLayer: the address and the state the page was given while an overlay was open stay with the page', () => {
    shared.layers.length = 0
    const { href } = location
    const page = { fyrqoIndex: 1, tab: 'one' }
    history.replaceState(page, '')
    const steps = heldSteps()
    try {
      const close = historyLayer(() => {})
      history.replaceState({ ...history.state, tab: 'two' }, '', '?tab=two')
      close()
      expect(steps.asked).toEqual([-1])
      history.replaceState(page, '', href)
      expect(closeLayers(page)).toBe(true)
      expect(location.search).toBe('?tab=two')
      expect(history.state).toEqual({ fyrqoIndex: 1, fyrqoLayer: 0, tab: 'two' })
      // Nothing changed: the entry is left as it is.
      const own = history.state
      historyLayer(() => {})()
      history.replaceState(own, '')
      const write = spyOn(history, 'replaceState')
      expect(closeLayers(own)).toBe(true)
      expect(write).not.toHaveBeenCalled()
      write.mockRestore()
    } finally {
      steps.restore()
      history.replaceState(null, '', href)
    }
  })

  test("closeLayers: Back from a closed overlay's entry goes on past the page's own; a step further does not", () => {
    shared.layers.length = 0
    const back = spyOn(history, 'back').mockImplementation(() => {})
    try {
      const closed = { fyrqoIndex: 4, fyrqoLayer: 1 }
      const arrive = (from: object | null, to: object | null): [ours: boolean, on: number] => {
        shared.entry = from
        back.mockClear()
        return [closeLayers(to), back.mock.calls.length]
      }
      expect(arrive(closed, { fyrqoIndex: 3 })).toEqual([true, 1])
      // In document mode the page's own entry says nothing, and nor does the new one of a jump to a #place.
      const { href } = location
      shared.href = href
      expect(arrive({ fyrqoIndex: 1, fyrqoLayer: 1 }, null)).toEqual([true, 1])
      history.pushState(null, '', '#place')
      expect(arrive({ fyrqoIndex: 1, fyrqoLayer: 1 }, null)).toEqual([false, 0])
      history.replaceState(null, '', href)
      // Chosen in the browser's list, another page's entry, and Forward to the overlay's.
      expect(arrive(closed, { fyrqoIndex: 1 })).toEqual([false, 0])
      expect(arrive({ fyrqoIndex: 5 }, closed)).toEqual([false, 0])
      expect(arrive({ fyrqoIndex: 3 }, closed)).toEqual([false, 0])
      // A dialog is open, with the entry of a menu that was closed in it on top: the press closes the dialog.
      history.replaceState({ fyrqoIndex: 3 }, '')
      let dialog = 0
      historyLayer(() => dialog++)
      const under = history.state
      expect(arrive({ fyrqoIndex: 5, fyrqoLayer: 2 }, under)).toEqual([true, 1])
      expect(dialog).toBe(0)
      // The page under it stays: the router has nothing to load.
      expect(arrive(under, { fyrqoIndex: 3 })).toEqual([true, 0])
      expect(dialog).toBe(1)
    } finally {
      back.mockRestore()
      shared.entry = null
      history.replaceState(null, '')
    }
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
