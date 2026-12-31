/**
 * A press while a page change is animated. The browser shows pictures of the page during a view transition, and gives a
 * press to the root element, not to the link or button that is seen: it would do nothing. So a press ends the
 * animation, and the click goes to what is under it. (Heard twice, by the loader and the router, it is still given once.)
 */
const root = document.documentElement
let down: PointerEvent | undefined

/** The innermost element at a place, also in the shadow root of a custom element. */
function under({ clientX: x, clientY: y }: MouseEvent): Element | null {
  let el = document.elementFromPoint(x, y)
  let inner = el?.shadowRoot?.elementFromPoint(x, y)
  while (inner && inner !== el) {
    el = inner
    inner = el.shadowRoot?.elementFromPoint(x, y)
  }
  return el
}

addEventListener(
  'pointerdown',
  (e: PointerEvent) => {
    const running = e.target === root && document.activeViewTransition
    down = running ? e : undefined
    if (running) running.skipTransition()
  },
  true,
)
addEventListener(
  'click',
  (e: MouseEvent) => {
    if (!down || !e.isTrusted || e.target !== root) return
    const to = under(e)
    // (Pressed on one thing and let go on another is no click.)
    if (!to || to === root || to !== under(down)) return
    e.stopImmediatePropagation()
    to.closest<HTMLElement>('a,button,input,select,textarea,summary,[tabindex]')?.focus()
    to.dispatchEvent(new MouseEvent('click', e))
  },
  true,
)
