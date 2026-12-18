---
title: Desktop & mobile apps
description: Ship a Fyrqo app to Windows, macOS, Linux, Android and iOS with Tauri 2, with the whole backend running offline inside the app.
section: Deploy
order: 4
---

# Desktop & mobile apps

The Tauri target (`fyrqo/tauri`, part of `fyrqo`) builds your app for [Tauri 2](https://tauri.app): small native apps that use the system WebView.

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
import { tauri } from 'fyrqo/tauri'
export default defineConfig({ adapter: tauri(), backend: { runtime: 'rust' } })
```

```bash
bun run build
bunx @tauri-apps/cli dev        # desktop, showing `fyrqo dev`
bunx @tauri-apps/cli build      # installers
bunx @tauri-apps/cli android init && bunx @tauri-apps/cli android build
```

## With the Rust runtime: everything in the app

Pages, loaders, actions, API routes and realtime channels run **inside the app**, served on a custom `fyrqo://` scheme by the `fyrqo-tauri` crate. No server, works offline. Channels use Tauri IPC instead of the network, through the same `connect()` API.

## With the TS runtime: static pages

The app is built as static files (like the [static adapter](/docs/deployment#static)). Server routes run on a server you deploy separately; point `fetch` or the typed client at it.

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
