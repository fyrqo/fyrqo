/** The browser side of an extension: a component on the page of another site. */
import type { JSX } from '#core'
import { render } from '#dom'

export interface MountOptions {
  /** The element of the page it is added to. Default: the page's body. */
  parent?: Element
  /** Its styles, as text: `import css from './panel.css' with { type: 'text' }`. The page's own do not reach it. */
  css?: string
}

/**
 * Draws a component into a page of another site, from a content script. It has a shadow root of its own, so neither its
 * styles nor the page's change the other. Returns what removes it again.
 */
export function mount(view: () => JSX.Element, options: MountOptions = {}): () => void {
  const host = document.createElement('div')
  const root = host.attachShadow({ mode: 'open' })
  if (options.css) {
    // Not a `<style>`: the page's content security policy can forbid one.
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(options.css)
    root.adoptedStyleSheets = [sheet]
  }
  const box = root.appendChild(document.createElement('div'))
  const end = render(view, box)
  // Before the page has a body (`runAt: 'document_start'`), beside where it will be.
  const parent = options.parent ?? document.body ?? document.documentElement
  parent.append(host)
  return () => {
    end()
    host.remove()
  }
}
