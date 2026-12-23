/**
 * Leaves `href` to the browser. An address that differs from the open one in nothing but its fragment would only be
 * scrolled to, and the page that is on screen would stay: that one is loaded again.
 */
export function leave(href: string): void {
  if (href.split('#')[0] === location.href.split('#')[0]) {
    history.replaceState(history.state, '', href)
    location.reload()
  } else location.assign(href)
}
