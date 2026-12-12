// Type-only checks for the JSX attribute types; `bun run typecheck` compiles this file.
import { For } from '../../src/core/flow.ts'
import type { JSX } from '../../src/core/jsx.ts'

// A custom element takes its own attributes, reactive ones included.
export const customElement: JSX.Element = (
  <pm-card heading="Your details" description="Plain elements">
    <pm-button variant="soft" icon-start={() => 'moon'} onClick={() => {}}>
      Save
    </pm-button>
  </pm-card>
)

// A built-in element keeps its exact attribute list.
export const builtIn: JSX.Element = (
  // @ts-expect-error `variant` is not an attribute of <button>
  <button type="button" variant="soft">
    Save
  </button>
)

// An element library that registers its tags (HTMLElementTagNameMap) keeps them custom: own attributes allowed, and
// one named like a built-in attribute (`loading` on a button) is the element's, not <img>'s.
declare global {
  interface HTMLElementTagNameMap {
    'x-typed-button': HTMLElement
  }
}
export const registered: JSX.Element = (
  <x-typed-button loading tone="danger" class="x" onClick={() => {}}>
    Busy
  </x-typed-button>
)

// An attribute given as `undefined` is left out; with exactOptionalPropertyTypes that is still allowed.
const maybe = undefined as string | undefined
export const leftOut: JSX.Element = (
  <a href="/pricing" title={maybe} aria-label={maybe}>
    Pricing
  </a>
)

// Global attributes the list has: spellcheck, inputmode, invoker commands.
export const globals: JSX.Element = (
  <>
    <input spellcheck="false" inputmode="search" autocomplete="off" />
    <button type="button" commandfor="menu" command="show-popover">
      Menu
    </button>
  </>
)

// `<For>` with a `key` passes the item and its position as accessors; without one, the item and a number
// (RFC 0016 part 3). The types follow the props, so code without a key compiles as before.
const todos: { id: string; title: string }[] = []
export const keyedFor: JSX.Element = (
  <For each={todos} key={(t) => t.id}>
    {(todo, index) => (
      <li>
        {index() + 1}. {todo().title}
      </li>
    )}
  </For>
)
export const plainFor: JSX.Element = (
  <For each={todos}>
    {(todo, index) => (
      <li>
        {index + 1}. {todo.title}
      </li>
    )}
  </For>
)
export const notAnAccessor: JSX.Element = (
  <For each={todos}>
    {(todo) => (
      // @ts-expect-error without a key, the item is the value itself, not an accessor
      <li>{todo().title}</li>
    )}
  </For>
)
