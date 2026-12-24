import { LIVE_PROPS } from '#config/keys'
import { delegated } from '#config/text'
import type { Live } from '#core/live-props'
import { attr, delegate, type Field, html, insert, on, prop, select, style } from './runtime.ts'

const PROPS = /^(?:value|checked|selected|muted|indeterminate|textContent|innerText)$/

/** Applies a props object to an element: events, refs, styles, properties and attributes. */
export function spread(
  el: HTMLElement,
  given: Record<string, unknown> | null | undefined,
  ownChildren = false,
): void {
  // `{...(busy && props)}` gives `false`.
  const props: Record<string, unknown> & { [LIVE_PROPS]?: Live } = Object(given)
  const bind = (key: string): void => {
    if (ownChildren && /^(?:children|textContent|innerText|innerHTML)$/.test(key)) return
    if (key === 'children') {
      insert(el, () => props.children)
    } else if (key === 'ref') {
      if (typeof props.ref === 'function') props.ref(el)
    } else if (/^on[A-Z:]/.test(key)) {
      const event = key[2] === ':' ? key.slice(3) : key.slice(2).toLowerCase()
      // As the compiler writes a handler that stands alone: one order, one `stopPropagation()` for all of them.
      if (delegated(event)) {
        Reflect.set(el, `$$${event}`, props[key])
        delegate([event])
      } else on(el, event, props[key] as EventListener)
    } else if (!key.startsWith('client:') && !/^on.|[\s"'<>/=\p{Cc}]|^$/iu.test(key)) {
      // Not `onclick: "…"` (script from data) nor a name no attribute has, as on the server (ssrSpread).
      const name = key === 'className' ? 'class' : key === 'htmlFor' ? 'for' : key
      const value = () => props[key]
      if (name === 'style') style(el, value)
      else if (name === 'innerHTML') html(el, value)
      else if (name === 'value' && el.localName === 'select') select(el, value)
      // As `isProperty` of the compiler: the `value` of a `<li>` or a `<progress>` is what its attribute says.
      else if (
        PROPS.test(name) &&
        (name !== 'value' || 'defaultValue' in el || el.localName.includes('-'))
      )
        prop(el, name, value, el.closest<Field>('select') ?? el)
      else attr(el, name, value)
    }
  }
  const live = props[LIVE_PROPS]
  if (live) live.names(bind)
  else Object.keys(props).forEach(bind)
}
