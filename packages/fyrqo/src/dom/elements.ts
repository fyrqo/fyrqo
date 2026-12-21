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
  const observer =
    typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver(
          (entries) => {
            for (const { target, isIntersecting } of entries)
              if (isIntersecting && target.isConnected) start(target)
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
    if (!customElements.get(tag))
      definitions[tag]?.[0]().catch((error) => {
        el.dispatchEvent(new CustomEvent('fyrqo:element-error', { bubbles: true, detail: error }))
      })
  }
  function scan() {
    for (const tag of waiting) {
      const when = definitions[tag]?.[1]
      for (const el of document.getElementsByTagName(tag)) {
        if (when === 'idle' && !idle.has(tag)) {
          if (!pending.has(tag)) {
            pending.add(tag)
            const run = () => {
              if (!waiting.has(tag)) return
              idle.add(tag)
              scan()
            }
            if (typeof requestIdleCallback === 'function')
              requestIdleCallback(run, { timeout: idleMs })
            else setTimeout(run, fallbackMs)
          }
          break
        }
        if (when !== 'visible' || !observer) {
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
  scan()
  return () => {
    waiting.clear()
    changes.disconnect()
    observer?.disconnect()
    observed.clear()
  }
}
