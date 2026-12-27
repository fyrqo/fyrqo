/** A browser the build makes an extension for. Those made on Chromium (Edge, Opera, Brave) take the one for `chrome`. */
export type ExtensionBrowser = 'chrome' | 'firefox'

/** Members of `manifest.json`, as the browsers write them. */
export type ManifestMembers = { [member: string]: ManifestValue | undefined }
/** A value in `manifest.json`. */
export type ManifestValue =
  string | number | boolean | null | readonly ManifestValue[] | ManifestMembers

/** The app's pages that the browser shows in a place of its own, by their route path (`/options`). */
export interface ExtensionPages {
  /** The window under the toolbar button. */
  popup?: string
  /** The options page. It opens in a tab. */
  options?: string
  /** Chrome's side panel, Firefox's sidebar. */
  sidePanel?: string
  /** In place of the new tab page. */
  newTab?: string
  /** A panel in the developer tools, with the extension's name. */
  devtools?: string
}

/** A script (and styles) that the browser adds to the pages of other sites. */
export interface ContentScript {
  /** The file, from the project's root: `src/content/panel.tsx`. It becomes one classic script. */
  entry: string
  /** The pages it runs on, as match patterns: `https://example.com/*`. */
  matches: readonly string[]
  excludeMatches?: readonly string[]
  /** Stylesheets added to those pages, from the project's root. */
  css?: readonly string[]
  /** Default: the browser's, `document_idle`. */
  runAt?: 'document_start' | 'document_end' | 'document_idle'
  /** Also in frames. Default: the top page alone. */
  allFrames?: boolean
  /** `MAIN` runs it among the page's own scripts, without the extension's APIs. Default: the browser's, `ISOLATED`. */
  world?: 'ISOLATED' | 'MAIN'
}

export interface ExtensionOptions {
  /** Default: `chrome` and `firefox`. */
  browsers?: readonly ExtensionBrowser[]
  pages?: ExtensionPages
  /** The background script, from the project's root: `src/background.ts`. It becomes one module. */
  background?: string
  content?: readonly ContentScript[]
  permissions?: readonly string[]
  /** The sites whose pages and APIs the extension may use: `https://api.example.com/*`. */
  hostPermissions?: readonly string[]
  /** More members of `manifest.json`, or others for those the build writes. Lists are added to. */
  manifest?: ManifestMembers
  /** The same, for Chrome alone. */
  chrome?: ManifestMembers
  /** The same, for Firefox alone. */
  firefox?: ManifestMembers
  /** Output folder under `outDir`. Default `extension`. */
  dir?: string
}

/** The files the build made, by the name the manifest gives them. */
export interface BuiltFiles {
  pages: ExtensionPages
  background?: string
  content: { script: ContentScript; js: string; css?: string }[]
  icons?: Record<string, string>
  /** The page that adds the panel to the developer tools. */
  devtools?: string
}
