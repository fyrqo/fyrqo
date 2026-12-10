// Type-only checks for the JSX attribute types; `bun run typecheck` compiles this file.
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
