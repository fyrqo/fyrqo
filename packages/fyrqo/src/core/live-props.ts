import { LIVE_PROPS } from '#config/keys'
import { computed, effect, getOwner, runWithOwner, untrack } from './reactive.ts'

type Props = Record<PropertyKey, unknown>
type Source = Props | null | undefined

/** What such props bring along for `mergeProps` and for `spread`, so that a page without them does not load it. */
export interface Live {
  merge(...sources: Source[]): Props
  /** Calls `bind` with each name, also one that comes later. One that goes has the value `undefined` from then on. */
  names(bind: (name: string) => void): void
}

/**
 * `mergeProps` for a spread that reads signals, `{...field.value}`, which comes as a function: the props follow it, and
 * so do their names. Merged or spread once more, in the component that gets them, they go on doing so. Internal:
 * `#core/live-props`, not the public API.
 */
export function liveProps(...sources: (Source | (() => Source))[]): Props {
  const all: { value: Props }[] = sources.map((s) =>
    typeof s === 'function' ? computed(() => Object(s())) : { value: Object(s) },
  )
  const latest = [...all].reverse()
  const from = (key: PropertyKey): Props | undefined =>
    latest.find(({ value }) => Object.hasOwn(value, key))?.value
  /** An element takes its handler once: these call the handler of the moment. */
  const handlers: Props = {}
  const live: Live = {
    merge: liveProps,
    names(bind) {
      const owner = getOwner()
      const bound = new Set<string>()
      effect(() => {
        // An element takes a handler or a `ref` once, so one that has no value yet, `{ onClick: on && open }`, waits.
        for (const name of Object.keys(props))
          if (!bound.has(name) && (!/^(?:on[A-Z:]|ref$)/.test(name) || props[name])) {
            bound.add(name)
            runWithOwner(owner, () => untrack(() => bind(name)))
          }
      })
    },
  }
  const get = (_: Props, key: PropertyKey): unknown => {
    if (key === LIVE_PROPS) return live
    const value = from(key)?.[key]
    if (typeof value !== 'function' || !/^on[A-Z:]/.test(String(key))) return value
    handlers[key] ??= function (this: unknown, ...args: unknown[]): unknown {
      const now = from(key)?.[key]
      return typeof now === 'function' ? now.apply(this, args) : undefined
    }
    return handlers[key]
  }
  const props = new Proxy<Props>(
    {},
    {
      get,
      has: (_, key) => !!from(key),
      ownKeys: () => [...new Set(all.flatMap(({ value }) => Reflect.ownKeys(value)))],
      getOwnPropertyDescriptor: (_, key) =>
        from(key) && { enumerable: true, configurable: true, get: () => get(_, key) },
    },
  )
  return props
}
