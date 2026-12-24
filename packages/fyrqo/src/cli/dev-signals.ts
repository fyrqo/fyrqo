interface LocalSignal {
  peek(): unknown
  value: unknown
}
type Mount = (start: () => unknown, island: HTMLElement) => () => void
type Signals = Map<string, LocalSignal>
type Snapshot = Map<string, unknown>

/**
 * Sent as source to the dev page, for the islands to find under `key`. Weak keys let removed and never-activated
 * islands fall out.
 */
export function liveSignals(key: string) {
  const live = new WeakMap<HTMLElement, Signals>()
  const pending = new WeakMap<HTMLElement, Snapshot>()
  let current: HTMLElement | undefined
  const mount = (run: Mount, start: () => unknown, el: HTMLElement) => {
    const previous = current
    current = el
    try {
      return run(() => {
        // A structural hydration mismatch invokes start again. Only the successful attempt
        // owns the live signals, but each attempt needs the original saved values.
        live.set(el, new Map())
        return start()
      }, el)
    } catch (error) {
      live.delete(el)
      throw error
    } finally {
      current = previous
      pending.delete(el)
    }
  }
  const capture = (name: string, slot: string, value: LocalSignal) => {
    if (!current || current.dataset.e !== name || typeof value?.peek !== 'function') return
    const signals = live.get(current)
    if (!signals || signals.has(slot)) return
    signals.set(slot, value)
    const saved = pending.get(current)
    if (saved?.has(slot)) value.value = saved.get(slot)
  }
  const groups = (root: Element) => {
    const map = new Map<string, HTMLElement[]>()
    for (const island of root.querySelectorAll<HTMLElement>('fyrqo-island')) {
      const { c, e, p, s, l, u } = island.dataset
      if (!c || !e) continue
      const id = JSON.stringify([c.replace(/-[a-z0-9]+\.js$/i, ''), e, p, s, l, u, island.id])
      const list = map.get(id) ?? []
      list.push(island)
      map.set(id, list)
    }
    return map
  }
  const snapshot = (el: HTMLElement): Snapshot | undefined => {
    const signals = live.get(el)
    if (!signals) return pending.get(el)
    const saved: Snapshot = new Map()
    for (const [slot, signal] of signals) {
      try {
        const value = signal.peek()
        if (
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.getPrototypeOf(value) !== Object.prototype
        )
          continue
        // DOM references and callbacks belong to the old instance: a copy of them fails.
        structuredClone(value)
        // The value itself, not the copy: two signals can hold the same object, and what a list holds can have methods.
        saved.set(slot, value)
      } catch {}
    }
    return saved
  }
  // The loader awaits import() before hydrating. Pair the replacement nodes synchronously
  // after the morph so their first binding reads the saved value, including on delayed activation.
  const refresh = (root: Element, morph: () => void): void => {
    const before = groups(root)
    morph()
    for (const [id, list] of groups(root)) {
      const old = before.get(id)
      if (old?.length !== list.length) continue
      for (const [index, el] of list.entries()) {
        const previous = old[index]
        if (
          !previous ||
          previous === el ||
          previous.isConnected ||
          previous.dataset.c === el.dataset.c
        )
          continue
        const saved = snapshot(previous)
        if (saved?.size) pending.set(el, saved)
      }
    }
  }
  const state = { mount, capture, refresh }
  Reflect.set(globalThis, Symbol.for(key), state)
  return state
}
