---
title: Control flow
description: Render lists with For (keyed by identity) and conditions with Show, on the server and in islands.
section: Core concepts
order: 4
---

# Control flow

## For

`For` renders a list. Rows are keyed by item identity: when the list changes, existing rows are moved rather than re-created, and removed rows are disposed.

```tsx
import { For } from 'fyrqo'

<ul>
  <For each={todos.value} fallback={<li>Nothing to do</li>}>
    {(todo) => <li>{todo.title}</li>}
  </For>
</ul>
```

## Show

```tsx
import { Show } from 'fyrqo'

<Show when={user.value} fallback={<a href="/login">Sign in</a>}>
  {(u) => <span>Hi {u.name}</span>}
</Show>
```

`children` can be JSX or a function that receives the truthy value.

## Plain expressions

Conditional expressions also work and stay reactive:

```tsx
{count.value > 10 && <p class="warning">That's a lot</p>}
```

Prefer `Show` and `For` for large subtrees and lists: they avoid re-creating DOM that hasn't changed.
