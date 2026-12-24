import './setup.ts'
import { beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { NAV_STEP_TIMEOUT } from '#config/defaults/navigation'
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
  const back = spyOn(history, 'back').mockImplementation(() => void asked.push('back'))
  return {
    asked,
    restore() {
      go.mockRestore()
      back.mockRestore()
    },
  }
}

/** The turn after the next frame, in which the entry of a closed overlay is looked at. */
const settled = (): Promise<unknown> =>
  new Promise((done) => requestAnimationFrame(() => setTimeout(done)))

describe('navigation (document mode)', () => {
  // The tests share one page: an overlay would take over the entry that one before left on it.
  beforeEach(() => {
    shared.entry = null
  })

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
    // Its own entry: one further than the page's (the router counts entries), with the page's state and address.
    expect(history.state).toEqual({
      fyrqoIndex: 5,
      fyrqoLayer: 1,
      fyrqoUnder: { 0: location.href },
      kept: 'yes',
    })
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

  test('historyLayer: an overlay opened while a closed one steps back keeps its entry (menu item opens a dialog)', async () => {
    shared.layers.length = 0
    history.replaceState(null, '')
    let dialogClosed = 0
    // Browsers traverse history later; hold the step back the way they do.
    const steps = heldSteps()
    const closeMenu = historyLayer(() => {})
    closeMenu()
    await settled()
    steps.restore()
    expect(steps.asked).toEqual([-1])
    expect(shared.stepping).toBeTruthy()
    historyLayer(() => dialogClosed++)
    // The step back arrives: it is ours, so the dialog stays open and gets its entry now.
    history.replaceState(null, '')
    expect(closeLayers(null)).toBe(true)
    expect(dialogClosed).toBe(0)
    expect((history.state as { fyrqoLayer?: number }).fyrqoLayer).toBe(1)
    // A real back press closes it, and the page stays.
    history.replaceState(null, '')
    expect(closeLayers(null)).toBe(true)
    expect(dialogClosed).toBe(1)
  })

  test('historyLayer: an address the app takes away right after the frame leaves no entry', async () => {
    // On a busy page Firefox and Safari tell a dialog that it is closed (`close`) after the frame.
    shared.layers.length = 0
    history.replaceState({ fyrqoIndex: 1 }, '')
    const { href } = location
    const steps = heldSteps()
    const close = historyLayer(() => {})
    history.replaceState(history.state, '', '?dialog=1')
    close()
    await new Promise(requestAnimationFrame)
    expect(steps.asked).toEqual([])
    history.replaceState(history.state, '', href)
    await settled()
    steps.restore()
    expect(steps.asked).toEqual([-1])
    history.replaceState({ fyrqoIndex: 1 }, '')
    expect(closeLayers(history.state)).toBe(true)
  })

  test('historyLayer: two overlays closed by one click are both stepped over, in one step', async () => {
    shared.layers.length = 0
    const page = { fyrqoIndex: 1 }
    history.replaceState(page, '')
    const steps = heldSteps()
    const closeDrawer = historyLayer(() => {})
    const drawer = history.state
    const closeMenu = historyLayer(() => {})
    closeMenu()
    closeDrawer()
    await settled()
    expect(steps.asked).toEqual([-2])
    history.replaceState(page, '')
    expect(closeLayers(page)).toBe(true)
    await settled()
    expect(steps.asked).toEqual([-2])
    // The drawer closes while the step out of the menu's entry is on its way: that arrives at the drawer's, which is left
    // as well.
    const closeSecond = historyLayer(() => {})
    historyLayer(() => {})()
    await settled()
    closeSecond()
    await settled()
    expect(steps.asked).toEqual([-2, -1])
    history.replaceState(drawer, '')
    expect(closeLayers(drawer)).toBe(true)
    expect(steps.asked).toEqual([-2, -1, -1])
    history.replaceState(page, '')
    expect(closeLayers(page)).toBe(true)
    expect(steps.asked).toEqual([-2, -1, -1])
    steps.restore()
  })

  test('historyLayer: an overlay that opens as another closes takes its entry over, and nothing moves', async () => {
    shared.layers.length = 0
    history.replaceState({ fyrqoIndex: 1 }, '')
    const steps = heldSteps()
    let dialog = 0
    historyLayer(() => {})()
    const { length, state } = history
    historyLayer(() => dialog++)
    await settled()
    expect([steps.asked, history.length, history.state]).toEqual([[], length, state])
    // Back closes it.
    history.replaceState({ fyrqoIndex: 1 }, '')
    expect(closeLayers(history.state)).toBe(true)
    expect([dialog, steps.asked]).toEqual([1, []])
    steps.restore()
  })

  test('historyLayer: with a frame in the page the entry stays, and the next overlay takes it over', async () => {
    shared.layers.length = 0
    const { href } = location
    history.replaceState({ fyrqoIndex: 1 }, '')
    const steps = heldSteps()
    Object.defineProperty(window, 'length', { value: 1, configurable: true })
    try {
      historyLayer(() => {})()
      await settled()
      const { length, state } = history
      expect(state).toEqual({ fyrqoIndex: 2, fyrqoLayer: 1, fyrqoUnder: { 0: href } })
      historyLayer(() => {})()
      await settled()
      expect([history.length, history.state]).toEqual([length, state])
      // Also with another address by now.
      history.replaceState(state, '', '?sort=name')
      historyLayer(() => {})()
      await settled()
      expect([history.length, history.state]).toEqual([length, state])
      expect(steps.asked).toEqual([])
    } finally {
      steps.restore()
      Reflect.deleteProperty(window, 'length')
      history.replaceState(null, '', href)
    }
  })

  test('historyLayer: with an address given while it was open the entry stays; Back goes past the one under it, which has the address then', async () => {
    shared.layers.length = 0
    const { href } = location
    const page = { fyrqoIndex: 1, tab: 'one' }
    history.replaceState(page, '')
    const steps = heldSteps()
    try {
      const { length } = history
      const close = historyLayer(() => {})
      history.replaceState({ ...history.state, tab: 'two' }, '', '?tab=two')
      close()
      await settled()
      // Nothing moves: no `popstate`, no `hashchange`, and the page has its address.
      expect([steps.asked, location.search]).toEqual([[], '?tab=two'])
      // The next one takes the entry over, whatever it does to the address.
      const closeNext = historyLayer(() => {})
      history.replaceState(history.state, '', '?tab=three')
      closeNext()
      await settled()
      expect([steps.asked, history.length]).toEqual([[], length + 1])
      // Back.
      history.replaceState(page, '', href)
      expect(closeLayers(page)).toBe(true)
      expect([location.search, steps.asked]).toEqual(['?tab=three', ['back']])
      expect(history.state).toEqual({
        fyrqoIndex: 1,
        fyrqoLayer: 0,
        fyrqoUnder: { 0: href + location.href },
        tab: 'two',
      })
    } finally {
      steps.restore()
      history.replaceState(null, '', href)
    }
  })

  test('historyLayer: a page whose app writes a state of its own with each address is left with one press as well', async () => {
    shared.layers.length = 0
    const { href } = location
    history.replaceState(null, '')
    const steps = heldSteps()
    try {
      const { length } = history
      for (const tab of ['two', 'three']) {
        const close = historyLayer(() => {})
        history.replaceState(null, '', `?tab=${tab}`)
        close()
        await settled()
      }
      // The second one took over the entry of the first.
      expect([steps.asked, history.length]).toEqual([[], length + 1])
      history.replaceState(null, '', href)
      expect(closeLayers(null)).toBe(true)
      expect([location.search, steps.asked]).toEqual(['?tab=three', ['back']])
    } finally {
      steps.restore()
      history.replaceState(null, '', href)
    }
  })

  test('historyLayer: an entry the app adds as the overlay closes does not count as that of the overlay', async () => {
    shared.layers.length = 0
    const { href } = location
    const page = { fyrqoIndex: 1 }
    history.replaceState(page, '')
    const steps = heldSteps()
    try {
      const close = historyLayer(() => {})
      history.pushState({ view: 2 }, '', '?view=2')
      close()
      await settled()
      // Two entries back, chosen in the browser's list: to the page's own, and not on from there.
      history.replaceState(page, '', href)
      expect(closeLayers(page)).toBe(false)
      expect([location.href, steps.asked]).toEqual([href, []])
    } finally {
      steps.restore()
      history.replaceState(null, '', href)
    }
  })

  test('historyLayer: an address given and taken away again while it was open is no reason to stay', async () => {
    shared.layers.length = 0
    const { href } = location
    const page = { fyrqoIndex: 1 }
    history.replaceState(page, '')
    const steps = heldSteps()
    try {
      const close = historyLayer(() => {})
      history.replaceState(history.state, '', '?dialog=1')
      close()
      // As a `close` handler of the app does it.
      history.replaceState({ ...history.state, seen: true }, '', href)
      await settled()
      expect(steps.asked).toEqual([-1])
      // What the app keeps in the entry comes along.
      history.replaceState(page, '')
      expect(closeLayers(page)).toBe(true)
      expect(history.state).toEqual({
        fyrqoIndex: 1,
        fyrqoLayer: 0,
        fyrqoUnder: { 0: href + href },
        seen: true,
      })
      // A page that keeps nothing gets nothing.
      history.replaceState(null, '')
      historyLayer(() => {})()
      await settled()
      history.replaceState(null, '')
      expect(closeLayers(null)).toBe(true)
      expect(history.state).toBe(null)
    } finally {
      steps.restore()
      history.replaceState(null, '', href)
    }
  })

  test('historyLayer: a step that never arrives is given up; nothing is stepped until the next page', async () => {
    shared.layers.length = 0
    history.replaceState({ fyrqoIndex: 1 }, '')
    const steps = heldSteps()
    try {
      const { length } = history
      historyLayer(() => {})()
      await settled()
      expect(steps.asked).toEqual([-1])
      const closeDialog = historyLayer(() => {})
      await Bun.sleep(NAV_STEP_TIMEOUT + 50)
      expect(shared.stepping).toBe(0)
      // The dialog has the entry of the menu.
      expect([history.length, history.state]).toEqual([
        length + 1,
        { fyrqoIndex: 2, fyrqoLayer: 1, fyrqoUnder: { 0: location.href } },
      ])
      closeDialog()
      await settled()
      expect(steps.asked).toEqual([-1])
    } finally {
      steps.restore()
      shared.still = false
      history.replaceState(null, '')
    }
  })

  test('historyLayer: a page back from the back/forward cache steps over the entry of a closed overlay again', async () => {
    shared.layers.length = 0
    const page = { fyrqoIndex: 1 }
    history.replaceState(page, '')
    const steps = heldSteps()
    try {
      // The browser asked for another document (`navigate`), and showed it.
      shared.still = true
      dispatchEvent(new Event('pagehide'))
      historyLayer(() => {})()
      await settled()
      expect(steps.asked).toEqual([-1])
      closeLayers(page)
    } finally {
      steps.restore()
      shared.still = false
      history.replaceState(null, '')
    }
  })

  test("closeLayers: Back from a closed overlay's entry goes on past the page's own; a step further does not", () => {
    shared.layers.length = 0
    const back = spyOn(history, 'back').mockImplementation(() => {})
    try {
      const { href } = location
      const closed = { fyrqoIndex: 4, fyrqoLayer: 1, fyrqoUnder: { 0: href } }
      const arrive = (from: object | null, to: object | null): [ours: boolean, on: number] => {
        shared.entry = from
        shared.href = location.href
        back.mockClear()
        return [closeLayers(to), back.mock.calls.length]
      }
      expect(arrive(closed, { fyrqoIndex: 3 })).toEqual([true, 1])
      // In document mode the page's own entry says nothing, and nor does the new one of a jump to a #place.
      const drawer = { ...closed, fyrqoIndex: 0 }
      expect(arrive(drawer, null)).toEqual([true, 1])
      history.pushState(null, '', '#place')
      expect(arrive(drawer, null)).toEqual([false, 0])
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
      const menu = { fyrqoIndex: 5, fyrqoLayer: 2, fyrqoUnder: { 0: href, 1: href } }
      expect(arrive(menu, under)).toEqual([true, 1])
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

  test('closeLayers: a later address of the page is not given up for the one a closed overlay has', () => {
    shared.layers.length = 0
    const back = spyOn(history, 'back').mockImplementation(() => {})
    const { href } = location
    const page = { fyrqoIndex: 3 }
    history.replaceState(page, '')
    try {
      historyLayer(() => {})
      const overlay = history.state
      // Back closes it, and the app writes an address.
      history.replaceState(page, '')
      expect(closeLayers(page)).toBe(true)
      const own = history.state
      history.replaceState(own, '', '?sort=name')
      // Forward to the overlay's entry, and Back.
      history.replaceState(overlay, '', href)
      expect(closeLayers(overlay)).toBe(false)
      history.replaceState(own, '', '?sort=name')
      expect(closeLayers(own)).toBe(false)
      expect([location.search, back.mock.calls.length]).toEqual(['?sort=name', 0])
    } finally {
      back.mockRestore()
      history.replaceState(null, '', href)
    }
  })

  test('closeLayers: one press leaves a page after Forward to the entry of a closed overlay and another address there', async () => {
    shared.layers.length = 0
    const { href } = location
    const page = { fyrqoIndex: 1 }
    history.replaceState(page, '')
    const steps = heldSteps()
    /** An overlay in which the page is given this address. */
    const choose = async (search: string): Promise<void> => {
      const close = historyLayer(() => {})
      history.replaceState(history.state, '', search)
      close()
      await settled()
    }
    try {
      await choose('?sort=name')
      const overlay = history.state
      const chosen = location.href
      // Back goes past it, which gives the page's own entry its address.
      history.replaceState(page, '', href)
      expect(closeLayers(page)).toBe(true)
      const own = history.state
      // Forward to it again.
      history.replaceState(overlay, '', chosen)
      closeLayers(overlay)
      await choose('?sort=date')
      history.replaceState(own, '', chosen)
      expect(closeLayers(own)).toBe(true)
      expect([location.search, steps.asked]).toEqual(['?sort=date', ['back', 'back']])
    } finally {
      steps.restore()
      history.replaceState(null, '', href)
    }
  })

  test("closeLayers: the address under a closed overlay's entry is known, whatever was opened since", async () => {
    shared.layers.length = 0
    const { href } = location
    history.replaceState(null, '')
    const steps = heldSteps()
    try {
      const close = historyLayer(() => {})
      history.replaceState(history.state, '', '?tab=two')
      close()
      await settled()
      const stayed = history.state
      const chosen = location.href
      // The app adds an entry, and a menu opens there.
      history.pushState(null, '', '?view=2')
      historyLayer(() => {})
      // Back from the menu, from the app's entry, and from the one that stayed.
      history.replaceState(null, '', '?view=2')
      closeLayers(null)
      history.replaceState(stayed, '', chosen)
      closeLayers(stayed)
      expect(steps.asked).toEqual([])
      history.replaceState(null, '', href)
      expect(closeLayers(null)).toBe(true)
      expect([location.href, steps.asked]).toEqual([chosen, ['back']])
    } finally {
      steps.restore()
      history.replaceState(null, '', href)
    }
  })

  for (const [router, page] of [
    ['with', { fyrqoIndex: 0 }],
    ['without', null],
  ] as const)
    test(`closeLayers: several entries back at once, from an overlay on an entry the app added, reach the page there (${router} the router)`, async () => {
      shared.layers.length = 0
      const { href } = location
      history.replaceState(page, '')
      const steps = heldSteps()
      try {
        // The page has an address that was chosen in an overlay, and Back pressed after that.
        const close = historyLayer(() => {})
        history.replaceState(history.state, '', '?tab=two')
        close()
        await settled()
        history.replaceState(page, '', href)
        closeLayers(page)
        const own = history.state
        const chosen = location.href
        // The app adds an entry, a menu opens there, and the page's is chosen in the browser's list.
        history.replaceState(null, '', '?view=2')
        historyLayer(() => {})
        history.replaceState(own, '', chosen)
        expect(closeLayers(own)).toBe(false)
        expect([location.href, history.state]).toEqual([chosen, own])
      } finally {
        steps.restore()
        history.replaceState(null, '', href)
      }
    })

  test('closeLayers: the first page keeps its state, also where the app added an entry with the same address', () => {
    shared.layers.length = 0
    const first = { fyrqoIndex: 0, step: 1 }
    // An entry the app added, and a menu on it. Then two entries back at once.
    history.replaceState({ step: 2 }, '')
    try {
      historyLayer(() => {})
      history.replaceState(first, '')
      expect(closeLayers(first)).toBe(false)
      expect(history.state).toEqual(first)
    } finally {
      history.replaceState(null, '')
    }
  })

  test('closeLayers: an entry the app added itself has no place in the count, also after an overlay on it', () => {
    shared.layers.length = 0
    const own = { view: 2 }
    history.replaceState(own, '')
    try {
      historyLayer(() => {})
      history.replaceState(own, '')
      expect(closeLayers(own)).toBe(true)
      expect(history.state.fyrqoIndex).toBeUndefined()
      expect(history.state).toMatchObject(own)
    } finally {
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
