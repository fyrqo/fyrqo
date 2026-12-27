/** The options of an app whose host opens pages by the names of their files (`Adapter.pageFiles`): a browser extension. */
import type { FyrqoConfig, ResolvedConfig } from './config.ts'

const ROUTER =
  "navigation 'client': left out. An extension has no server for the next page, so links load it as a document."
const PWA =
  'pwa: left out. The store installs and updates an extension; its pages have no manifest and service worker of a site.'

/**
 * What was read of a config, as such a host can use it, and what was left out of it. A named app inherits the project's
 * options, and what its site needs (a client router, a PWA) must not have to be undone by hand for the extension.
 */
export function forPageFiles<T extends { config: FyrqoConfig }>(
  read: T,
): T & { left: Pick<ResolvedConfig, 'leftOut'> } {
  if (!read.config.adapter?.pageFiles) return { ...read, left: {} }
  const { navigation, pwa, app, ...rest } = read.config
  const { navigation: ofApp, ...pages } = app ?? {}
  const router = (navigation ?? ofApp ?? 'document') !== 'document'
  return {
    ...read,
    config: { ...rest, app: pages },
    left: { leftOut: [...(router ? [ROUTER] : []), ...(pwa ? [PWA] : [])] },
  }
}
