type Import = () => Promise<unknown>
type Entry = readonly [Import, 'load' | 'idle' | 'visible']

/** Watch only tags reachable from this page. The loader owns the lifetime of the observer. */
export function watchElements(
  definitions: Record<string, Entry>,
  rootMargin: string,
  idleMs: number,
  fallbackMs: number,
) {
  const waiting = new Set(Object.keys(definitions).filter((tag) => !customElements.get(tag)))
  const idle = new Set<string>()
  const pending = new Set<string>()
  const observed = new Set<Element>()
  let stopped = false
  const observer =
    typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver(
          (entries) => {
            for (const { target, isIntersecting } of entries) {
              if (!target.isConnected) continue
              if (isIntersecting) start(target)
              // No box at all, such as a closed dialog or a menu that is hidden until it is defined: it can never come
              // into view, so its definition loads when idle. It stays watched: shown before that, it loads at once.
              else if (!target.getClientRects().length) whenIdle(target.localName)
            }
          },
          { rootMargin },
        )
  const changes = new MutationObserver(() => {
    for (const el of observed) if (!el.isConnected) forget(el)
    scan()
  })
  function forget(el: Element) {
    observer?.unobserve(el)
    observed.delete(el)
  }
  function start(el: Element) {
    const tag = el.localName
    if (!waiting.delete(tag)) return
    for (const target of observed) if (target.localName === tag) forget(target)
    if (!waiting.size) changes.disconnect()
    const get = definitions[tag]?.[0]
    if (get && !customElements.get(tag)) load(el, get, true)
  }
  /** A script can be lost on its way (a network that changes): asked for once more, after a pause, before it is an error. */
  function load(el: Element, get: Import, again: boolean) {
    get().catch((error) => {
      if (again) setTimeout(() => stopped || load(el, get, false), idleMs)
      else
        el.dispatchEvent(new CustomEvent('fyrqo:element-error', { bubbles: true, detail: error }))
    })
  }
  function whenIdle(tag: string) {
    if (pending.has(tag)) return
    pending.add(tag)
    const run = () => {
      if (!waiting.has(tag)) return
      idle.add(tag)
      scan()
    }
    const ric = typeof requestIdleCallback === 'function'
    if (ric) requestIdleCallback(run, { timeout: idleMs })
    // Idle callbacks can wait without end (a busy machine, a hidden tab): the timer bounds them, as for islands.
    setTimeout(run, ric ? idleMs : fallbackMs)
  }
  function scan() {
    for (const tag of waiting) {
      const when = definitions[tag]?.[1]
      for (const el of document.getElementsByTagName(tag)) {
        if (when === 'idle' && !idle.has(tag)) {
          whenIdle(tag)
          break
        }
        if (when !== 'visible' || !observer || idle.has(tag)) {
          start(el)
          break
        }
        if (!observed.has(el)) {
          observer.observe(el)
          observed.add(el)
        }
      }
    }
  }
  if (waiting.size) changes.observe(document.body, { childList: true, subtree: true })
  const release = answerButtons(definitions, start)
  scan()
  return () => {
    stopped = true
    release()
    waiting.clear()
    changes.disconnect()
    observer?.disconnect()
    observed.clear()
  }
}

/**
 * A button can open an element whose definition is not there yet. Load it at once, and do what the last press asked for
 * as soon as it is defined. A `commandfor` button sends the element a `command`, a `popovertarget` button nothing.
 */
function answerButtons(definitions: Record<string, unknown>, start: (el: Element) => void) {
  let last: Event | undefined
  const press = (e: Event) => {
    const { target } = e
    if (!(target instanceof Element)) return
    const command: unknown = Reflect.get(e, 'command')
    const button: unknown = command
      ? Reflect.get(e, 'source')
      : target.closest('[popovertarget]:not([popovertargetaction=hide])')
    if (!(button instanceof HTMLElement)) return
    const el = command
      ? target
      : document.getElementById(button.getAttribute('popovertarget') ?? '')
    if (!(el instanceof HTMLElement)) return
    const { localName: tag, popover } = el
    if (!definitions[tag] || customElements.get(tag)) return
    last = e
    customElements.whenDefined(tag).then(() => {
      if (last !== e || !el.isConnected) return
      const open = command
        ? el.dispatchEvent(e) && /^(show|toggle)-popover$/.test(String(command))
        : !e.defaultPrevented
      // One that was a popover before has been opened, or closed again, by the browser itself.
      if (open && !popover && el.popover) el.togglePopover({ force: true, source: button })
    })
    start(el)
  }
  const events = ['command', 'click']
  for (const type of events) document.addEventListener(type, press, true)
  return () => {
    last = undefined
    for (const type of events) document.removeEventListener(type, press, true)
  }
}
