import { hydrate as start } from '#dom'

export { render } from '#dom'

/** Bind a component to existing server HTML. In development the console names an element that does not match. */
export function hydrate(fn: () => unknown, container: Element): () => void {
  // Vite puts a constant here, so a build has none of this.
  if (import.meta.env?.DEV)
    container.addEventListener('fyrqo:mismatch', (e) =>
      console.warn(
        '[fyrqo] This element does not hold what its component renders, so what differs was drawn again (there focus, scroll position and text in fields are lost). Use the same props on the server and in the browser, and put the server HTML into the element without anything around it.',
        e.target,
        e instanceof CustomEvent ? e.detail : e,
      ),
    )
  return start(fn, container)
}
