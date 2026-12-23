import { type ParentProps, signal } from 'fyrqo'

/** An app shell that is an island: a menu and a search field of its own, and the page as its children. */
export function Shell(props: ParentProps) {
  const open = signal(false)
  return (
    <div class="shell">
      <aside>
        <button type="button" id="menu" onClick={() => (open.value = !open.value)}>
          {open.value ? 'Menu open' : 'Menu closed'}
        </button>
        <input id="find" aria-label="Find" />
      </aside>
      <main>{props.children}</main>
    </div>
  )
}
