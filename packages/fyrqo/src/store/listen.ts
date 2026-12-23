import { onCleanup } from '#core'

/** Listens until the current owner ends. */
export function listen(target: EventTarget, type: string, fn: (e: Event) => void): void {
  target.addEventListener(type, fn)
  onCleanup(() => target.removeEventListener(type, fn))
}
