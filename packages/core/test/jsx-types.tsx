// Type-only checks for the JSX attribute types; `bun run typecheck` compiles this file.
import type { JSX } from '../src/jsx.ts'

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
