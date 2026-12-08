# @fyrqo/target-tauri

Desktop (macOS, Windows, Linux) and mobile (Android, iOS) apps with [Tauri 2](https://tauri.app).

```ts
// fyrqo.config.ts
import { tauri } from '@fyrqo/target-tauri'
export default defineConfig({ adapter: tauri() })
```

```sh
bun add -d @fyrqo/target-tauri @tauri-apps/api
fyrqo tauri init --identifier com.example.notes   # writes src-tauri
bun run build                                     # once, then:
bunx @tauri-apps/cli dev                          # or build / android init / ios init
```

**Two ways to run**

| `backend.runtime` | In the app | Server routes |
| --- | --- | --- |
| `ts` | static pages (adapter-static) | on a remote server you deploy |
| `rust` | the whole app in-process: pages, loaders, API, realtime | none needed, works offline |

With the Rust runtime, `src-tauri` serves the app on a custom `fyrqo://` scheme through the
`fyrqo-tauri` crate, and realtime channels go over Tauri IPC instead of the network. In
`tauri dev` the window shows `fyrqo dev` (TS, live reload) as usual.

**In the browser code**, once (an island every page loads, for example):

```ts
import { installTauri } from '@fyrqo/target-tauri/client'
installTauri() // IPC transport for channels; Android back button; a no-op on the web
```

The Android back button goes back in history (closing dialogs and other `historyLayer`s first);
on the first page it exits the app (or calls `installTauri({ backButton: { atRoot } })`).
Needs `@tauri-apps/api` 2.12 or later.

Icons: `bunx @tauri-apps/cli icon path/to/icon.png`. Linux builds need WebKitGTK
(`libwebkit2gtk-4.1-dev`); Android needs the Android SDK and NDK; iOS needs macOS and Xcode.
