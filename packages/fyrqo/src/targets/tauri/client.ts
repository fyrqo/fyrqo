/**
 * Browser side of a Tauri app: realtime channels over Tauri IPC (when the app embeds the Rust
 * runtime) and the Android back button.
 *
 *   import { installTauri } from '@fyrqo/target-tauri/client'
 *   installTauri()            // in an island or client module that every page loads
 */

import { type IpcTransport, setIpcTransport } from '@fyrqo/realtime/client'
import { exit, onBackButtonPress } from '@tauri-apps/api/app'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'

/** Channels through the `fyrqo_open` / `fyrqo_send` / `fyrqo_close` commands (src-tauri). */
export const tauriTransport: IpcTransport = {
  async open(name, url, onFrame, onClose) {
    const frames = new Channel<string>(onFrame)
    const id = await invoke<number>('fyrqo_open', { name, url, onFrame: frames })
    let open = true
    return {
      send: (text) => {
        if (open) invoke('fyrqo_send', { id, frame: text }).catch(onClose)
      },
      close: () => {
        if (!open) return
        open = false
        void invoke('fyrqo_close', { id }).catch(() => {})
      },
    }
  },
}

/** Whether the page is the app's embedded Rust server (not the dev server or a remote site). */
export function isEmbedded(): boolean {
  return (
    isTauri() &&
    typeof location !== 'undefined' &&
    (location.protocol === 'fyrqo:' || location.hostname === 'fyrqo.localhost')
  )
}

export interface BackButtonOptions {
  /** At the first page: `exit` (default) closes the app; or your own function (a confirm, …). */
  atRoot?: 'exit' | (() => void)
}

/**
 * Android back button: goes back in history (closing dialogs and other `historyLayer`s first,
 * since they are history entries); at the first page, exits or calls `atRoot`.
 * Returns a function that restores the default behaviour.
 */
export async function handleBackButton(options: BackButtonOptions = {}): Promise<() => void> {
  const listener = await onBackButtonPress(({ canGoBack }) => {
    if (canGoBack) history.back()
    else if (typeof options.atRoot === 'function') options.atRoot()
    else void exit(0)
  })
  return () => void listener.unregister()
}

export interface InstallOptions {
  /** Realtime over IPC when the app embeds the Rust runtime. Default `true`. */
  ipc?: boolean
  /** Android back button handling; `false` keeps Tauri's default. */
  backButton?: BackButtonOptions | false
}

/** Sets up both; does nothing outside Tauri, so the same code runs on the web. */
export function installTauri(options: InstallOptions = {}): void {
  if (!isTauri()) return
  if (options.ipc !== false && isEmbedded()) setIpcTransport(tauriTransport)
  if (options.backButton !== false) void handleBackButton(options.backButton || {})
}
