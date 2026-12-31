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

```js
const _tmpl$0 = template('<p class="count">Count: </p>')
const el = _tmpl$0()
insert(el, () => count.value) // only this text node updates
```

## Attributes and props

- Use `class` (or `className`) and `for` (or `htmlFor`).
- `style` takes a string or an object, such as `style={{ color: 'red', marginTop: '1rem' }}`. Use trusted CSS. For user preferences, map input to a fixed set of properties and allowed values. HTML escaping does not validate CSS or URLs.
- `class` also accepts an object: `class={{ active: isActive.value }}`.
- `checked`, `innerHTML`, `textContent` and the `value` of a field or a custom element are set as DOM properties. The `value` of `<progress>`, `<meter>`, `<li>`, `<button>`, `<option>` and `<data>` is an attribute: `<progress value={done.value} max={9} />` without a number shows that something is going on.
- `ref={(el) => …}` receives the element. An omitted optional ref does nothing.
- `{...props}` forwards attributes, handlers and children in source order. Later properties win. Explicit children replace spread content. A spread of `null`, `undefined` or `false` contributes nothing.
- A spread that reads reactive state follows it: `<input {...field.value} />` gets another attribute or handler when the signal has one, and `<button {...(busy.value && { disabled: true })} />` loses `disabled` again. A spread of a variable, `{...rest}`, has the names that it has when the element is made, and their values stay reactive.
- Spread only trusted props. Attribute names are checked and inline event strings are dropped, but `innerHTML` is a raw HTML sink, including through a spread. Pick allowed fields when working with data from a request.
- The server renders `<textarea value={bio} />` as escaped text. A select's `value` selects the matching options, including an array for `multiple`. Give each option an explicit `value` when its label differs from the stored value. When options arrive later, the browser selects the `value` that you pass, or what the visitor has chosen since. The visitor's choice holds until you pass another `value`, a handler sets the field itself, or the form is reset.
- Boolean ARIA and enumerated attributes such as `draggable` and `spellcheck` keep the words `true` and `false`. A presence-only attribute such as `disabled` is omitted when false.

Expressions that read reactive state (calls, member access) are wrapped automatically. Writing `{count.value}` keeps the text in sync, and you can also pass a signal directly: `{count}`. A function in the same place is read as well: `<p title={() => name.value}>{() => name.value}</p>`. Each server runtime writes both forms into the first HTML.

### Drawings and formulas

A component can return a part of an SVG drawing or of a MathML formula, such as `<g>`, `<linearGradient>` or `<mfrac>`: the compiler knows their elements by name. HTML has `<a>`, `<title>`, `<style>` and `<script>` too. Write those inside of an element of the drawing. An `<a>` around parts of a drawing, `<a href="/"><circle r="4" /></a>`, is a link of the drawing.

### Text and valid nesting

Use text children for trusted CSS and `<script type="application/ld+json">{JSON.stringify(data)}</script>` for structured data. The server preserves quotes and ampersands while protecting the closing tag. Keep executable script out of dynamic JSX children. A title, style or textarea with several child expressions updates as a single text binding, so hydration markers never appear in its text.

Write an explicit `<tbody>` around table rows. A browser inserts it otherwise, changing the path to each binding during hydration. Move asynchronous work above JSX and pass the result into a prop, condition or list.

## Events

An event's `currentTarget` has the element's own type. For example, `<input onInput={e => name.value = e.currentTarget.value} />` reads a string.

Every event of the DOM has its attribute, such as `onTimeUpdate` and `onEnded` of a `<video>`. `on:` takes any other name as it is, so a wrapper can listen to what a [custom element](/docs/elements) inside it sends: `<div on:shop-change={(event: CustomEvent) => save(event.detail)}>`.

`onClick`, `onInput`, `onKeyDown` and the other common bubbling events are **delegated**: one listener on the document handles every element. Other events, such as `onScroll`, attach to the element itself.

```tsx
<button type="button" onClick={() => save()}>Save</button>
```

A handler behaves the same whether it stands alone, next to a spread or inside it. The handler of the inner element runs first, and `event.stopPropagation()` in it keeps the outer ones from running:

```tsx
<article {...rest} onClick={open}>
  <button type="button" onClick={(e) => { e.stopPropagation(); remove(todos, todo.id) }}>Delete</button>
</article>
```

Delegated handlers need their element in the document, and they run after the listeners you add yourself with `addEventListener`. `onTouchStart` and `onTouchMove` attach to the element: `event.preventDefault()` can hold back scrolling there, but not in a touch listener on the document.

## Props stay reactive

Dynamic props are passed as getters, so a child reads the latest value without the parent re-running:

```tsx
<Badge count={cart.count.value} /> // Badge reads props.count; it updates in place
```

> [!TIP]
> Don't destructure props at the top of a component if you need them to stay reactive. Read `props.count` where you use it.
