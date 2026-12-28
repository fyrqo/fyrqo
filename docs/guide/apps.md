---
title: Desktop & mobile apps
description: Ship a Fyrqo app to Windows, macOS, Linux, Android and iOS with Tauri 2, with the backend running offline inside the app.
section: Deploy
order: 5
---

# Desktop & mobile apps

The Tauri target (`fyrqo/tauri`, part of `fyrqo`) builds your app for [Tauri 2](https://tauri.app): small native apps that use the system WebView.

The same project can also be a site, a PWA and a [browser extension](/docs/extension): see [how each form makes its pages](/docs/extension#one-app-every-form).

## Named applications

Run `fyrqo tauri init --service viewer --identifier com.example.viewer` to select a named
application. With a single Tauri target, the CLI can infer it. The default project is
`src-tauri` beside the start file. Set a distinct `tauriDir` for each project sharing a folder.
Initialization refuses to overwrite existing scaffold files. Keep the identifier stable after signing.

The generated commands start the selected service alone on its development port and build that
service's output. A TypeScript target packages static files and can call a remote API. An
embedded Rust target also packages server resources and the generated Rust module. Building web
assets or generating the shell alone does not compile, sign or test the native app.

## Install

Tauri's JavaScript API is your app's dev dependency, not Fyrqo's (`fyrqo add tauri` runs the same command). The browser side, `fyrqo/tauri/client`, is bundled with it, and a build that imports it without the API stops with this command:

```bash
bun add -d @tauri-apps/api
```

## Usage

```bash
fyrqo tauri init --identifier com.example.notes
```

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { tauri } from 'fyrqo/tauri'
export default defineConfig({ adapter: tauri(), backend: { runtime: 'rust' } })
```

```bash
bun run build
bunx @tauri-apps/cli dev        # desktop, showing `fyrqo dev`
bunx @tauri-apps/cli build      # installers
bunx @tauri-apps/cli android init && bunx @tauri-apps/cli android build
```

On Android, forms and API calls that send data [do not work](#on-android-no-request-that-sends-data) with the Rust runtime.

## With the Rust runtime: everything in the app

Pages, loaders, actions, API routes and realtime channels run **inside the app**, served on a custom `fyrqo://` scheme by the `fyrqo-tauri` crate. No server, works offline. Channels use Tauri IPC instead of the network, through the same `connect()` API.

### Data, sessions and jobs

- **Databases and files** (`data: { db: { driver: 'sqlite', path: 'app.db' } }`): a relative path starts in the folder that
  Tauri gives the app for each user (`app_data_dir()`, such as `~/.local/share/com.example.notes` on Linux).
- **`ctx.session`:** the key is made in that folder when the app starts for the first time (`session.key`), so you ship
  none. A `SESSION_SECRET` in the environment comes first. What should last belongs in `ctx.kv` or `ctx.db`, not in the
  session: that is a cookie, and the WebView of Linux keeps none for `fyrqo://` pages, so a session ends there with its
  request.
- **Jobs and schedules** run while the app is open, from its first page on. A closed app runs nothing: with
  `jobs: { driver: 'database' }` what is left waits for the next start, when a schedule also makes up for the latest run
  that it missed ([jobs](/docs/jobs)).
- **`onStart` and `init`** run before the first page, and **`onStop`** when the app closes, after the running jobs. A phone
  may end an app without a word, so save what matters when it changes.

`fyrqo tauri init` writes what this needs into `src-tauri/src/lib.rs`. A project from before has these three places to
change:

```rust title="src-tauri/src/lib.rs"
// in `setup`, in place of `Handler::load(app::app(), &dist)`
let data = app.path().app_data_dir()?;
let handler = fyrqo_tauri::Handler::load_in(app::app(), &dist, &data)?;

// at the end, in place of `.run(tauri::generate_context!())` and its `.expect(…)`
.build(tauri::generate_context!())
.expect("error while building the app")
.run(|app, event| {
    if let tauri::RunEvent::Exit = event {
        tauri::async_runtime::block_on(app.state::<Fyrqo>().handler.stop());
    }
});
```

### On Android: no request that sends data

Android's WebView does not pass on the body of a request. A `POST` form, an action or an API call that sends data would
run without it, so it answers 501 with that reason, and a build for Android prints it. Pages, loaders, `GET` endpoints,
calls without a body and channels work. To save something in an Android app, send it over a [channel](/docs/realtime) or
to a server of your own. Desktop and iOS have no such limit.

- `tauri android dev` shows the pages of `fyrqo dev`, where forms do work: try them in a build.
- A form without fields looks the same as one that lost them, so it is refused too.
- A body without a `Content-Type` (`fetch(url, { method: 'POST', body: bytes })`) looks like no body at all: the route
  runs and finds it empty. Set the header, so that the call is refused.

## With the TS runtime: static pages

The app is built as static files (like the [static adapter](/docs/deployment#static)). A page keeps the data its loader read during the build, so load what changes in the browser. Server routes run on a server you deploy separately; point `fetch` or the typed client at it. `fyrqo preview` shows these files as the window will.

## In the browser

```ts
import { installTauri } from 'fyrqo/tauri/client'
installTauri() // does nothing on the web
```

It routes channels over IPC and handles the **Android back button**: it goes back in history (closing open dialogs and menus first, since Fyrqo's `historyLayer` puts them in history); on the first page it exits, or calls your `atRoot` function.

## Requirements

Linux builds need WebKitGTK (`libwebkit2gtk-4.1-dev`), Android builds the Android SDK and NDK, iOS builds macOS with Xcode.

## Icons

Set `icon` in `fyrqo.config.ts` (an SVG, which needs `bun add -d @resvg/resvg-wasm` as on [PWA & icons](/docs/pwa#install), or a PNG of at least 512×512): `fyrqo tauri init` and every build
write Tauri's icons from it, the desktop set in `src-tauri/icons` (PNGs, `icon.ico`, `icon.icns`) and, once
`tauri android init` or `tauri ios init` has made the mobile projects, their launcher and App Store icons at the
sizes those projects list. The same `icon` gives the web app its favicon and manifest icons: see
[PWA & icons](/docs/pwa).
