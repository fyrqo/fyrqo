---
title: Browser extensions
description: Build an extension for Chrome and Firefox from the pages, islands and stores of your app, with a background script and content scripts.
section: Deploy
order: 14
---

# Browser extensions

The extension target (`fyrqo/extension`, part of `fyrqo`) makes a Manifest V3 extension for Chrome and for Firefox. The popup, the options page and the side panel are pages of your app, with its islands and stores. Edge, Opera and Brave take the one for Chrome.

## One app, every form

List the [`forms`](/docs/services#one-app-in-several-forms) of an app to build it as a site, a desktop app and an extension from one source. The adapter of each form decides how its pages are made, so you set no render mode yourself:

| Form | Adapter | Pages are made | Loaders, actions, endpoints, channels |
| --- | --- | --- | --- |
| Web | none, or one of a [host](/docs/deployment) | per request, or as each route [says](/docs/rendering) | on your server |
| [PWA](/docs/pwa) | the same, with `pwa` | the same, and kept for offline use | on your server |
| [Desktop, mobile](/docs/apps), Rust | `tauri()` with `runtime: 'rust'` | per request, inside the app | inside the app |
| [Desktop, mobile](/docs/apps), TypeScript | `tauri()` | by the build | loaders during the build; the rest on your server |
| Extension | `extension()` | by the build | loaders during the build; the rest on your server |

## An example

This extension puts a button on the pages of a shop, keeps the notes you make with it, and lists them in its popup. The site and the extension are two apps of one project:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { extension } from 'fyrqo/extension'

export default defineConfig({
  icon: 'src/icon.png',
  services: {
    web: { routes: { exclude: ['/popup', '/options'] } },
    extension: {
      routes: { include: ['/popup', '/options'] },
      adapter: extension({
        pages: { popup: '/popup', options: '/options' },
        background: 'src/background.ts',
        content: [{ entry: 'src/content.tsx', matches: ['https://shop.example.com/*'] }],
        permissions: ['storage'],
        firefox: {
          browser_specific_settings: {
            gecko: {
              id: 'price-notes@example.com',
              data_collection_permissions: { required: ['none'] },
            },
          },
        },
      }),
    },
  },
})
```

The types of the browser's own API are a dev dependency of your app:

```bash
bun add -d @types/chrome
```

`chrome.*` returns promises in both browsers, so one script works in both.

```ts title="src/notes.ts"
export interface Note {
  page: string
  text: string
}

export async function allNotes(): Promise<Note[]> {
  const { notes } = await chrome.storage.local.get<{ notes: Note[] }>({ notes: [] })
  return notes
}

/** Asks the background script to keep a note. Returns how many there are. */
export const addNote = (note: Note): Promise<number> =>
  chrome.runtime.sendMessage<Note, number>(note)
```

The background script is the one that writes, so two tabs cannot overwrite each other's notes:

```ts title="src/background.ts"
import { allNotes, type Note } from './notes.ts'

let last: Promise<unknown> = Promise.resolve()

async function keep(note: Note): Promise<number> {
  const notes = [...(await allNotes()), note]
  await chrome.storage.local.set({ notes })
  return notes.length
}

chrome.runtime.onMessage.addListener<Note, number>((note, _sender, answer) => {
  last = last.then(() => keep(note)).then(answer)
  return true // the answer comes later
})
```

The popup is a page with an island, and the options page changes a [store](/docs/state-management) that the popup reads:

```tsx title="src/routes/popup/+page.tsx"
import { NoteList } from '../../components/NoteList.tsx'

export const head = { title: 'Price notes' }

export default function Popup() {
  return (
    <main>
      <h1>Price notes</h1>
      <NoteList />
      <a href="/options">Options</a>
    </main>
  )
}
```

```tsx title="src/components/NoteList.tsx"
import { For, onMount, Show, signal } from 'fyrqo'
import { useStore } from 'fyrqo/store'
import { allNotes, type Note } from '../notes.ts'
import { settingsStore } from '../stores/settings.ts'

export function NoteList() {
  const settings = useStore(settingsStore)
  const notes = signal<Note[]>([])
  onMount(() => {
    void allNotes().then((found) => {
      notes.value = found
    })
  })
  return (
    <section>
      <p class="count">{notes.value.length} notes</p>
      <ul>
        <For each={notes.value}>
          {(note) => (
            <li>
              {note.text}
              <Show when={settings.addresses.value}>
                <small> {note.page}</small>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </section>
  )
}
```

```ts title="src/stores/settings.ts"
import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

export const settingsStore = defineStore(
  'settings',
  () => {
    const addresses = signal(false)
    return {
      addresses,
      toggle: () => {
        addresses.value = !addresses.value
      },
    }
  },
  { persist: true },
)
```

```tsx title="src/routes/options/+page.tsx"
import { Settings } from '../../components/Settings.tsx'

export const head = { title: 'Options' }

export default function Options() {
  return (
    <main>
      <h1>Options</h1>
      <Settings />
    </main>
  )
}
```

```tsx title="src/components/Settings.tsx"
import { useStore } from 'fyrqo/store'
import { settingsStore } from '../stores/settings.ts'

export function Settings() {
  const settings = useStore(settingsStore)
  return (
    <label>
      <input
        type="checkbox"
        checked={settings.addresses.value}
        onChange={() => settings.toggle()}
      />{' '}
      Show the address of each page
    </label>
  )
}
```

A popup is as wide as its content, so give the page a width. The browsers also set different fonts:

```css title="src/app.css"
body {
  min-width: 18rem;
  font: 1rem/1.5 system-ui;
}
```

`mount()` draws a component into the page of the shop. It has a shadow root of its own, so the shop's styles do not reach it and yours do not reach the shop:

```tsx title="src/content.tsx"
import { signal } from 'fyrqo'
import { mount } from 'fyrqo/extension/client'
import css from './content.css' with { type: 'text' }
import { addNote } from './notes.ts'

function NoteButton() {
  const count = signal(0)
  const add = async () => {
    count.value = await addNote({ page: location.href, text: document.title })
  }
  return (
    <button type="button" onClick={add}>
      Note this price ({count.value})
    </button>
  )
}

mount(() => <NoteButton />, { css })
```

```css title="src/content.css"
button {
  position: fixed;
  right: 1rem;
  bottom: 1rem;
  padding: 0.5rem 1rem;
}
```

## Build and try it

```bash
fyrqo build extension
```

This writes a folder and a zip for each browser. The zip is what you upload to the store, and the same sources always give the same bytes.

```text
dist/extension/extension/
  chrome/       chrome://extensions → Developer mode → Load unpacked
  chrome.zip
  firefox/      about:debugging → This Firefox → Load Temporary Add-on → manifest.json
  firefox.zip
```

After another build, press reload there. `fyrqo dev extension` shows the pages in a tab, with live updates. A tab of `fyrqo dev` is not an extension: it has no `chrome.*`, and the background and content scripts do not run. Check for `chrome.storage` where an island should work there too.

## Options

| Option | What it is |
| --- | --- |
| `pages` | `popup`, `options`, `sidePanel`, `newTab` and `devtools`: route paths. A path without a page stops the build. |
| `background` | One module. It is Chrome's service worker and Firefox's event page, and both end when they have nothing to do: keep state in `chrome.storage`. |
| `content` | A list of `{ entry, matches, excludeMatches, css, runAt, allFrames, world }`. Each entry becomes one classic script. |
| `permissions`, `hostPermissions` | As the browsers name them. In Firefox the user can take back a host permission at any time. |
| `manifest` | More members of `manifest.json`, or others for those that the build writes. |
| `chrome`, `firefox` | The same, for one browser. |
| `browsers` | `['chrome', 'firefox']` unless you say otherwise. |
| `dir` | The output folder in `outDir`: `extension`. |

Paths of files start in the project's root. In `manifest`, `chrome` and `firefox`, objects are merged and lists are added to; any other value takes the place of the one before.

The name, the description and the version come from `package.json`, from the one beside the app's start file if there is one. Add a `version` if yours has none. A browser takes only numbers in a version (`1.4.0`, not `1.4.0-beta.1`), so set `manifest: { version }` for a test version. The icons are drawn from [`icon`](/docs/pwa#icon).

What the two browsers name differently, the build writes for each: `background.service_worker` or `background.scripts`, `side_panel` with its permission or `sidebar_action`. A `devtools` page becomes a panel with the extension's name.

Mozilla signs a new extension only with an `id` and with `data_collection_permissions`. That is your statement about the data you collect, so the build warns when it is missing and never fills it in. Mozilla also asks for the sources of minified code: upload your repository with the commands `bun install` and `fyrqo build extension`.

## What differs from a site

- **No inline scripts.** Neither browser runs them in an extension. The build puts each one into a file, in the same place of the page. It names a script of another server, an `onclick="…"` in your HTML and an import map, which no extension runs.
- **Pages are files.** `/options` is `options.html`. Links, `GET` forms and [`navigate()`](/docs/navigation) find the file, also for links that an island makes and for new tabs. Your own `location.href = '/options'` does not: use `navigate()`. For `chrome.tabs.create()`, use `chrome.runtime.getURL('options.html')`. In the browser, `location.pathname` is `/options.html`.
- **Each page is loaded as a document.** The client router and `pwa` are left out here if the project has them, and the build says so.
- **Data is from the build.** A page keeps what its loaders read then. Actions, endpoints and channels are on your server: call it from an island with `fetch` or the [typed client](/docs/services), and list its address in `hostPermissions`. The build lists the pages with loaders and the routes that an extension does not have.
- **Names that start with `_`** belong to Chrome. The build's own files are in `fyrqo/` here, not in `_fyrqo/`. Such a route, or such a file in `public/`, stops the build.
- **Content scripts and the background script** see public variables only, like islands. They have no catalogs of [`i18n`](/docs/i18n): a page of the extension can be translated, and a content script takes its texts from a message or from `chrome.i18n`. In a content script, Chrome has no custom elements.
- **TypeScript only.** The pages are made during the build, so the Rust and the Duoryn runtime have nothing to run here.

`fyrqo preview extension` shows the built pages in a tab.
