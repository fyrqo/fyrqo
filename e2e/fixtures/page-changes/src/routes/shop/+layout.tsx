import { For, type LayoutProps } from 'fyrqo'
import { Spaces } from '../../components/Spaces.tsx'

const PAGES = ['orders', 'people']

/** An app shell from a component library: a custom element around the side bar, its menus and the page. */
export default function ShopLayout(props: LayoutProps) {
  return (
    <>
      <x-app open={props.url.search === '?menu'}>
        <aside slot="side">
          <button type="button" id="space" popovertarget="spaces">
            Acme
          </button>
          <div id="spaces" popover>
            <button type="button">Northwind</button>
            <button type="button">Globex</button>
          </div>
          <nav>
            <For each={PAGES}>
              {(name) => (
                <a
                  href={`/shop/${name}`}
                  aria-current={props.url.pathname === `/shop/${name}` ? 'page' : undefined}
                >
                  {name}
                </a>
              )}
            </For>
          </nav>
          <textarea id="draft" aria-label="Draft" />
        </aside>
        <a slot="menu" id="everybody" href="/shop/people">
          Everybody
        </a>
        <main>{props.children}</main>
      </x-app>
      <Spaces client:load />
    </>
  )
}
