---
'fyrqo': minor
---

The control-flow components and `<Image>` follow their data once an island is live (findings 73 to 77 of the GPT audit of 2026-12-12). Each kept something from an earlier value, so a screen that changes records could show one record and act on another.

- **`<Show>` with a function of the value.** `<Show when={user.value}>{(u) => …}</Show>` ran the function once while `when` stayed truthy. **Before:** changing `user` straight from Ada to Bea left the label on Ada, and a button in it still acted for Ada (only a change through `null` rendered Bea). **Now:** another truthy value (another object, or `1` to `2`) calls the function again and disposes what the previous call rendered. JSX children still render once while `when` stays truthy.
- **`<For>` takes a `key`** (RFC 0016, part 3). The number `<For>` passes is the row's position **when the row was created**: rows are kept when the list is reordered, so after `[A, B]` became `[B, A]`, a handler reading `rows[index]` in the first row (now B) reached A. The guide now says what that number is. With `key={(row) => row.id}`, rows are matched by key, not object identity, and `children` gets the item and the row's current position as accessors: `{(row, index) => <li>{index() + 1}. {row().name}</li>}`. A refetched list (new objects, the same keys) keeps each row, its focus and what was typed into it, and updates only what changed; two items with the same key get a row each, in order. Without `key` nothing changes, and the types follow the props, so existing code compiles as before. The server and the Rust runtime render a keyed list as they render any list (`KeyedForProps` is exported for its props).

The client runtime grows by 96 bytes (3,682 to 3,778 B brotli; its budget goes from 3.6 KB to 3.69 KB).
