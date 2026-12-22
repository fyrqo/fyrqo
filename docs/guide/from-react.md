---
title: Coming from React
description: A cheat sheet for React developers (and AI coding assistants): what is the same, what is different, and the mistakes to avoid.
section: Getting started
order: 4
---

# Coming from React

Fyrqo uses TSX and function components, so most of it looks familiar. Three things are different:

1. **A component runs once.** There is no re-render. State lives in [signals](/docs/signals), and only the DOM that reads a signal updates.
2. **Pages are HTML from the server.** Only [islands](/docs/islands), components that use signals, events, refs or stores, load JavaScript. Everything else ships 0 KB.
3. **Data comes from the server.** A page's `loader` runs on the server and its result arrives as `data`; forms post to an `action`. See [Loaders & actions](/docs/data-loading).

## Cheat sheet

| React | Fyrqo |
| --- | --- |
| `const [n, setN] = useState(0)` | `const n = signal(0)`; read `n.value`, write `n.value = 1` |
| `useMemo(() => a * b, [a, b])` | `computed(() => a.value * b.value)` (no dependency arrays) |
| `useEffect(() => …, [x])` | `effect(() => …)`: tracks what it reads; teardown with `onCleanup` |
| `useEffect(() => { … return cleanup }, [])` | `onMount(() => { … return cleanup })` (browser only) |
| `useRef` for an element | `ref={(el) => (input = el as HTMLInputElement)}` |
| `useContext` / `createContext` | `createContext`, `provide`, `useContext` from `fyrqo` |
| Redux, Zustand, a context store | `defineStore` + `useStore` from `fyrqo/store` ([State management](/docs/state-management)) |
| `className="a"` | `class="a"` (`className` also works); `class={{ active: on.value }}` |
| `htmlFor` | `for` (`htmlFor` also works) |
| `dangerouslySetInnerHTML={{ __html: s }}` | `innerHTML={s}` (not sanitized: only trusted HTML) |
| `style={{ marginTop: 8 }}` | `style={{ marginTop: '8px' }}` (numbers get no `px`), or a string |
| `items.map((i) => <li key={i.id}>…</li>)` | `<For each={items.value}>{(i) => <li>…</li>}</For>`: keyed by identity, no `key` |
| `{ok ? <A /> : <B />}` | Works and stays reactive; `<Show when={…} fallback={…}>` for large subtrees |
| `onChange` on a text input (every keystroke) | `onInput`. `onChange` is the DOM `change` event: it fires on commit |
| `onDoubleClick` | `onDblClick` |
| `fetch` in `useEffect` | A `loader` on the server, or `resource()` from `fyrqo/store` in an island |
| `next/head`, Helmet | `export const head = { title, description }` in the page or layout |
| `"use client"` | Nothing: the compiler finds islands. `'use island'` forces one |

## Events

The event name is everything after `on`, lowercased: `onClick` → `click`, `onKeyDown` → `keydown`, `onPointerDown` → `pointerdown`. There are no synthetic events: handlers receive the DOM event. `currentTarget` is typed as `HTMLElement`, so cast it for element-specific fields:

```tsx
import { signal } from 'fyrqo'

export function NameField() {
  const name = signal('')
  return (
    <label>
      Name
      <input
        value={name.value}
        onInput={(e) => (name.value = (e.currentTarget as HTMLInputElement).value)}
      />
      <span>Hello, {name.value || 'stranger'}</span>
    </label>
  )
}
```

## Props

Dynamic props are passed as getters, so a child always reads the latest value. Destructuring at the top of a component reads them once, and the value no longer updates:

```tsx
import type { ParentProps } from 'fyrqo'

export function Badge(props: ParentProps<{ count: number }>) {
  return <span class="badge">{props.count}</span> // not: const { count } = props
}
```

Islands are the exception: their props are serialized to JSON in the HTML. Pass strings, numbers, booleans, arrays and plain objects. Static [island children](/docs/islands#static-children) stay in the HTML. Functions are dropped (with a warning in dev), and a `Map` or `Set` arrives as `{}`. To share state or actions between islands, use a [store](/docs/state-management) instead of callback props.

## Layouts and islands

A layout (`+layout.tsx`) wraps the page through `props.children`. If a layout binds an event or creates a signal, it becomes an island, so the page itself becomes a static slot during hydration. Keep layouts static and put the interactive parts (a menu toggle, a theme switch, a cart badge) in small island components that the layout renders:

```tsx title="src/routes/+layout.tsx"
import type { LayoutProps } from 'fyrqo'
import { MenuButton } from '../components/MenuButton.tsx'

export default function Layout(props: LayoutProps) {
  return (
    <>
      <header>
        <a href="/">Home</a>
        <MenuButton />
      </header>
      <main>{props.children}</main>
    </>
  )
}
```

## Other differences

- **TypeScript only.** `fyrqo dev` and `fyrqo build` refuse `.js`, `.jsx`, `.mjs` and `.cjs` files in `src`, and require a tsconfig with `strict` and `exactOptionalPropertyTypes`.
- **Route params are `string | undefined`** under `noUncheckedIndexedAccess`: write `params.slug ?? ''`.
- **Server code is portable by default.** Loaders, actions, endpoints and server-rendered components must stay within what the [Rust backend](/docs/rust-backend#portable-ts) can translate, or the build stops and names the line. Set `portable: false` in `fyrqo.config.ts` for a TS-only app that uses any npm package on the server. Islands are never restricted.
- **Links are plain `<a href>`.** There is no `<Link>`: the browser prerenders on hover, or the router takes over in [client navigation](/docs/navigation) mode.
- **Forms work without JavaScript.** `<form method="post">` posts to the page's `action`.
- **No `window` during server rendering.** Put browser APIs in `onMount`, or render the page in the browser with `export const ssr = false`.
