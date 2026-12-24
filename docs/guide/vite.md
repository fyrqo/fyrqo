---
title: Vite on Node
description: Compile Fyrqo TSX or JSX in a Vite project, render HTML on Node and hydrate the same root in the browser.
section: Getting started
order: 6
---

# Vite on Node

Use `fyrqo/vite` to compile components inside a Vite app. You can install, develop and build
with Node and npm. For the integrated file router, loaders, lazy island bundles, deployment
adapters and Rust builds, use the [Fyrqo CLI](/docs/cli).

## Add the plugin

Use [a Node version supported by Vite](https://vite.dev/guide/). The release smoke test
uses Vite 8. In a new directory run `npm init -y` first.

```bash
npm install fyrqo
npm install -D vite
```

```js title="vite.config.mjs"
import { defineConfig } from 'vite'
import { fyrqo } from 'fyrqo/vite'

export default defineConfig({ plugins: [fyrqo()] })
```

For TypeScript, set `jsx` to `"preserve"`, `jsxImportSource` to `"fyrqo"` and
`moduleResolution` to `"bundler"`. Vite strips the remaining TypeScript after Fyrqo
compiles the JSX.

## Mount a component

```html title="index.html"
<!doctype html>
<html lang="en">
  <head><title>Counter</title></head>
  <body>
    <main></main>
    <script type="module" src="/client.tsx"></script>
  </body>
</html>
```

```tsx title="Counter.tsx"
import { signal } from 'fyrqo'

export function Counter() {
  const count = signal(0)
  return <button onClick={() => count.value++}>Count {count.value}</button>
}
```

```tsx title="client.tsx"
import { hydrate, render } from 'fyrqo/vite/client'
import { Counter } from './Counter'

const root = document.querySelector('main')
if (root) {
  const mount = root.hasChildNodes() ? hydrate : render
  const dispose = mount(() => <Counter />, root)
  import.meta.hot?.dispose(dispose)
}
```

Run `npx vite` for development and `npx vite build` for production. Add `vite/client` to
your TypeScript `types` if you use the hot reload API. Mounting returns a disposer. Call
it before removing the root so signals and event handlers can be released.

## Render HTML on the server

```tsx title="server.tsx"
import { renderToString } from 'fyrqo/vite/server'
import { Counter } from './Counter'

export function renderPage() {
  return renderToString(() => <Counter />)
}
```

Run `npx vite build --ssr server.tsx --outDir dist-server`. In your
[Vite SSR host](https://vite.dev/guide/ssr), call `await renderPage()` for each request.
Put the returned HTML inside the empty `<main>` in the built index, as it is: the comments
in it tell `hydrate` where a value starts and ends. Use the same props in
both entries. The client example above attaches to the existing nodes. A part that doesn't
match the component is drawn again, and in development the console names the element. What a
visitor typed before the script arrived [stays](/docs/islands#form-fields). Each server render
has a fresh request scope and waits for async content. A second argument such as
`{ timeout: 3000 }` bounds the wait in milliseconds.

The plugin bundles the TypeScript runtime in the Vite SSR build. Import the compiled
server entry from Node. Keep `fyrqo` out of `ssr.external` and leave `fyrqo/vite` in the
Vite config. The compiler and its parser stay out of the app's runtime bundles.

## Scope and boundaries

- The plugin compiles `.tsx` and `.jsx` under the Vite root, skipping packages, virtual
  modules and asset queries such as `?raw`. To mix JSX frameworks, set
  `fyrqo({ include: id => id.startsWith('src/widgets/') })` and exclude that folder
  in the other JSX plugin. IDs are project-relative and use forward slashes.
- `onIslands(id, names, mode)` reports reactive components for each compilation.
  Replace the previous list for that ID and mode (`dom` or `ssr`), including when the
  list is empty. [Imported hooks](/docs/islands#imported-hooks) are followed through your
  files, packages, `resolve.alias` and tsconfig `paths`, not through other plugins. This
  integration hydrates the chosen root together. Your Vite entry controls dynamic imports
  and activation.
- Keep secrets in server modules. Browser imports of `*.server.ts`, `src/server/`,
  `fyrqo/server-only` and server entry points fail. Use `serverOnly: ['backend']` to
  add folders. The same holds for what a Web Worker imports. The compiler removes server exports such as `loader` and their exclusive
  imports from client `+page.tsx` files. Vite supplies no route dispatcher.
- Vite controls [which variables are public](https://vite.dev/config/shared-options.html#envprefix).
  To use Fyrqo's prefix, set `envPrefix: 'FYRQO_PUBLIC_'` in the Vite config.
  A browser module that reads another one stops the build, unless the Vite config gives it a value with
  `define`, `include` leaves the file to another plugin, or Vitest runs it.
  Browser checks cover direct named environment reads. Keep secrets out of Vite
  `define`, asset imports, public folders and HTML. The CLI's final bundle scan and
  request policies belong to the full [Fyrqo build](/docs/cli).
