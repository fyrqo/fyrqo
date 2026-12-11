---
title: Components & JSX
description: Write components as plain functions that return TSX. Fyrqo compiles them to DOM templates for the browser and string rendering for the server.
section: Core concepts
order: 2
---

# Components & JSX

A component is a function that takes props and returns JSX. It runs **once**: reactivity lives in signals, not in re-rendering.

```tsx
import type { ParentProps } from 'fyrqo'

export function Card(props: ParentProps<{ title: string }>) {
  return (
    <section class="card">
      <h2>{props.title}</h2>
      {props.children}
    </section>
  )
}
```

## What the compiler emits

Fyrqo compiles each JSX tree twice:

- **Server**: string concatenation with escaping. Event handlers and refs are dropped.
- **Browser** (islands only): a `<template>` cloned per instance, plus direct bindings for the dynamic parts.

```tsx
<p class="count">Count: {count.value}</p>
```

becomes, in the browser:

```ts
const _tmpl$0 = template('<p class="count">Count: </p>')
const el = _tmpl$0()
insert(el, () => count.value) // only this text node updates
```

## Attributes and props

- Use `class` (or `className`) and `for` (or `htmlFor`).
- `style` takes a string or an object: `style={{ color: 'red', marginTop: '1rem' }}`.
- `class` also accepts an object: `class={{ active: isActive.value }}`.
- `value`, `checked`, `innerHTML` and `textContent` are set as DOM properties.
- `ref={(el) => …}` receives the element.
- `{...props}` spreads attributes and events. Event handlers are functions (`onClick`); a key like `onclick: "…"` and a name no attribute can have (with a space, a quote, `<>/=`) are left out, so props from data can't add script or break the tag.

Expressions that read reactive state (calls, member access) are wrapped automatically. Writing `{count.value}` keeps the text in sync, and you can also pass a signal directly: `{count}`.

## Events

`onClick`, `onInput`, `onKeyDown` and the other common bubbling events are **delegated**: one listener on the document handles every element. Other events, such as `onScroll`, attach to the element itself.

```tsx
<button type="button" onClick={() => save()}>Save</button>
```

## Props stay reactive

Dynamic props are passed as getters, so a child reads the latest value without the parent re-running:

```tsx
<Badge count={cart.count.value} /> // Badge reads props.count; it updates in place
```

> [!TIP]
> Don't destructure props at the top of a component if you need them to stay reactive. Read `props.count` where you use it.
