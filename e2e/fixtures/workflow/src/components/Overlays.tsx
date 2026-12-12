import { onMount } from 'fyrqo'
import { historyLayer } from 'fyrqo/navigation'

/**
 * The overlays an app has, each with a link to another page, a link to a place on this one and (the dialog) a
 * form: a modal dialog and a popover menu, which the router gives a history entry, and a `<details>` menu and a
 * drawer, which ask for theirs with `historyLayer`. The drawer has a menu of its own inside.
 *
 * Choosing something closes the overlay it was chosen in, in the same click, as a menu does. The test names
 * the overlays that stay open instead in `data-keep` on `<html>` (the router closes those).
 */
export function Overlays() {
  onMount(() => {
    const kept = (id: string): boolean =>
      (document.documentElement.dataset.keep ?? '').split(' ').includes(id)
    const chosen = (e: Event): boolean =>
      e.type === 'submit' || (e.target instanceof Element && !!e.target.closest('a'))
    /** Closes the overlay `id` with `close` when something in it is chosen. */
    const closing = (id: string, close: () => void): void => {
      const el = document.getElementById(id)
      for (const type of ['click', 'submit'])
        el?.addEventListener(type, (e) => {
          if (chosen(e) && !kept(id)) close()
        })
    }

    const dialog = document.getElementById('dialog')
    if (dialog instanceof HTMLDialogElement) {
      document.getElementById('open-dialog')?.addEventListener('click', () => dialog.showModal())
      closing('dialog', () => dialog.close())
    }
    for (const id of ['menu', 'drawer-menu']) {
      const menu = document.getElementById(id)
      closing(id, () => menu?.hidePopover())
    }

    // A disclosure used as a menu: its entry comes and goes with `toggle`, which the browser sends a moment
    // after it opened or closed.
    const more = document.getElementById('more')
    if (more instanceof HTMLDetailsElement) {
      let release: (() => void) | undefined
      more.addEventListener('toggle', () => {
        if (more.open) {
          release = historyLayer(() => {
            more.open = false
          })
        } else release?.()
      })
      closing('more', () => {
        more.open = false
      })
    }

    // A drawer that is not a popover: it lets go of its entry in the same breath it closes in.
    const drawer = document.getElementById('drawer')
    if (drawer) {
      let release: (() => void) | undefined
      const close = (): void => {
        drawer.hidden = true
        release?.()
      }
      document.getElementById('open-drawer')?.addEventListener('click', () => {
        drawer.hidden = false
        release = historyLayer(close)
      })
      closing('drawer', close)
    }
  })
  // Called for each overlay: every one gets elements of its own.
  const links = () => (
    <>
      <a class="go" href="/records/2">
        Record 2
      </a>
      <a class="place" href="#place">
        A place on this page
      </a>
    </>
  )
  return (
    <div class="overlays">
      <button id="open-dialog" type="button">
        Open the dialog
      </button>
      <dialog id="dialog">
        {links()}
        <form class="search" action="/records/2">
          <input name="q" aria-label="Search" value="invoice" />
          <button type="submit">Search</button>
        </form>
      </dialog>

      <button id="open-menu" type="button" popovertarget="menu">
        Open the menu
      </button>
      <nav id="menu" popover>
        {links()}
      </nav>

      <details id="more">
        <summary>More</summary>
        {links()}
      </details>

      <button id="open-drawer" type="button">
        Open the drawer
      </button>
      <div id="drawer" hidden>
        {links()}
        <button id="open-drawer-menu" type="button" popovertarget="drawer-menu">
          Open the drawer's menu
        </button>
        <nav id="drawer-menu" popover>
          {links()}
        </nav>
      </div>

      {/* Outside every overlay: a click on it dismisses an open menu and follows the link. */}
      <a id="outside" href="/records/2">
        Record 2, from the page
      </a>
    </div>
  )
}
