/**
 * Runs first on each page of an extension. There is no server that answers `/options` with `options.html`, so a link to
 * a page gets the name of its file just before the browser follows it. That also holds for a link an island made, and
 * for one that opens in a new tab.
 */
import { PAGE_FILE_KEY } from '#config/keys'

function decoded(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** The address of the file of a page in `files` (`/options.html`). Any other address stays as it is. */
export function pageFile(files: ReadonlySet<string>, href: string, base: string): string {
  if (!URL.canParse(href, base)) return href
  const url = new URL(href, base)
  const own = new URL(base)
  // Not `origin`: that of an extension's address is `null` by the standard.
  if (url.protocol !== own.protocol || url.host !== own.host) return href
  const asked = decoded(url.pathname)
  if (files.has(asked)) return href
  const path = asked.replace(/\/+$/, '')
  const file = [`${path}.html`, `${path}/index.html`].find((name) => files.has(name))
  if (!file) return href
  url.pathname = file.split('/').map(encodeURIComponent).join('/')
  return url.href
}

function follow(element: Element, attribute: string, to: (href: string) => string): void {
  const href = element.getAttribute(attribute)
  if (href === null) return
  const file = to(href)
  if (file !== href) element.setAttribute(attribute, file)
}

/** Watches the links and forms of the page, and tells `navigate()` the files. */
export function pageLinks(names: readonly string[]): void {
  const files = new Set(names)
  const to = (href: string): string => pageFile(files, href, location.href)
  Reflect.set(globalThis, PAGE_FILE_KEY, to)
  // A press comes before every way to open a link with a pointer, the focus before the keyboard's, and a script clicks.
  for (const type of ['pointerdown', 'focusin', 'click'])
    addEventListener(
      type,
      (event) => {
        for (const node of event.composedPath())
          if (node instanceof Element && node.matches('a[href],area[href]'))
            follow(node, 'href', to)
      },
      true,
    )
  addEventListener(
    'submit',
    (event) => {
      if (event.target instanceof Element) follow(event.target, 'action', to)
      if (event instanceof SubmitEvent && event.submitter) follow(event.submitter, 'formaction', to)
    },
    true,
  )
}
