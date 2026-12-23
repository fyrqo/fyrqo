---
title: Control flow
description: Render lists with For (keyed by identity or by a key) and conditions with Show, on the server and in islands.
section: Core concepts
order: 4
---

# Control flow

## For

`For` renders a list. Rows are keyed by item identity: when the list changes, existing rows are moved rather than re-created, and removed rows are disposed. The list can be a new array each time, or a [`reactive`](/docs/signals#reactive-write-it-as-plain-javascript) one that you change in place (`push`, `splice`, `sort`, `list[0] = item`).

```tsx
import { For } from 'fyrqo'

<ul>
  <For each={todos.value} fallback={<li>Nothing to do</li>}>
    {(todo) => <li>{todo.title}</li>}
  </For>
</ul>
```

The second argument, `(todo, index)`, is the row's position **when the row was created**. A row is kept when the list is reordered or an item is added before it, so after that the number is no longer its position. Don't use it to find the row's item in the list (`todos.value[index]`): an action would reach another row. Use the item itself (`todo.id`), or a `key`.

When a list changes its order, the fewest rows move: if the last item goes to the top, one row does. In browsers with [`moveBefore()`](https://developer.mozilla.org/docs/Web/API/Element/moveBefore), a row that moves also keeps its animations and what its frames have loaded. In others it loses them, and only the rows that stay keep them. The focus stays where it is in every browser.

### Keyed rows

With `key`, rows are matched by what identifies an item, not by object identity. A refetched list has new objects, and with `key` each row stays: its focus, what was typed into it and its animations are kept, and only what changed updates. `children` then gets the item and the row's current position as accessors (functions), because both can change while the row stays:

```tsx
<For each={todos.value} key={(todo) => todo.id}>
  {(todo, index) => (
    <li>
      {index() + 1}. {todo().title}
      <button onClick={() => remove(todos, todo().id)}>Delete</button>
      <button onClick={() => move(todos, index(), index() - 1)}>Up</button>
    </li>
  )}
</For>
```

- A row is created once per key, and disposed when its key leaves the list.
- `todo()` and `index()` read the current values, also in an event handler or a timer that runs later, after the list has changed.
- Two items with the same key get a row each, matched in order: the first item with that key keeps the first row.
- On the server, and in the [Rust runtime](/docs/rust-backend), each row renders once, so `key` changes nothing in the HTML.

## Show

```tsx
import { Show } from 'fyrqo'

<Show when={user.value} fallback={<a href="/login">Sign in</a>}>
  {(u) => <span>Hi {u.name}</span>}
</Show>
```

`children` can be JSX or a function that receives the truthy value. The function runs again when `when` changes to another truthy value (one account to the next, `1` to `2`), and what the previous call rendered is disposed: a label or an action never keeps the previous value. JSX children render once while `when` stays truthy.

## Plain expressions

Conditional expressions also work and stay reactive:

```tsx
{count.value > 10 && <p class="warning">That's a lot</p>}
```

Prefer `Show` and `For` for large subtrees and lists: they avoid re-creating DOM that hasn't changed.
