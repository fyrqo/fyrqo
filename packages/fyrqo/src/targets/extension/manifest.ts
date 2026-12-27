/** The manifests of a browser extension (Manifest V3): what Chrome and Firefox write alike, and what they do not. */
import { EXTENSION_DESCRIPTION_MAX, EXTENSION_NAME_MAX } from '#config/defaults-hosts'
import { isRecord } from '#config/guards'
import type { BuiltFiles, ExtensionBrowser, ExtensionOptions, ManifestMembers } from './types.ts'

/** What the project says of itself in `package.json`. */
export interface Project {
  name?: string
  version?: string
  description?: string
}

/** What the build knows and an extension's manifest says. */
export interface ManifestInput {
  project: Project
  options: ExtensionOptions
  files: BuiltFiles
}

/** `extra` over `base`: objects are merged, a list is added to, and any other value takes the place of the old one. */
export function merge(base: ManifestMembers, extra: ManifestMembers = {}): ManifestMembers {
  const out: ManifestMembers = { ...base }
  for (const [name, value] of Object.entries(extra)) {
    const old = out[name]
    if (Array.isArray(old) && Array.isArray(value))
      out[name] = [...old, ...value.filter((v) => !old.includes(v))]
    else if (isRecord(old) && isRecord(value)) out[name] = merge(old, value)
    else out[name] = value
  }
  return out
}

/** The members with a value: an empty list or object says nothing. */
const filled = (members: ManifestMembers): ManifestMembers =>
  Object.fromEntries(
    Object.entries(members).filter(
      ([, v]) => v !== undefined && (typeof v !== 'object' || v === null || Object.keys(v).length),
    ),
  )

function contentScripts({ content }: BuiltFiles): ManifestMembers[] {
  return content.map(({ script, js, css }) =>
    filled({
      matches: [...script.matches],
      exclude_matches: [...(script.excludeMatches ?? [])],
      js: [js],
      css: css ? [css] : [],
      run_at: script.runAt,
      all_frames: script.allFrames,
      world: script.world,
    }),
  )
}

/** What each browser names in its own way. */
const OWN: Record<ExtensionBrowser, (files: BuiltFiles) => ManifestMembers> = {
  chrome: ({ background, pages }) => ({
    ...(background ? { background: { service_worker: background, type: 'module' } } : {}),
    ...(pages.sidePanel
      ? { side_panel: { default_path: pages.sidePanel }, permissions: ['sidePanel'] }
      : {}),
  }),
  // Firefox runs the background as an event page: it has no `service_worker`.
  firefox: ({ background, pages }) => ({
    ...(background ? { background: { scripts: [background], type: 'module' } } : {}),
    ...(pages.sidePanel ? { sidebar_action: { default_panel: pages.sidePanel } } : {}),
  }),
}

/** The manifest for one browser: what the build made, then the config's `manifest`, then the browser's own members. */
export function manifestFor(browser: ExtensionBrowser, input: ManifestInput): ManifestMembers {
  const { project, options, files } = input
  const { pages } = files
  const shared = filled({
    manifest_version: 3,
    name: project.name,
    version: project.version,
    description: project.description,
    icons: files.icons,
    action: pages.popup ? { default_popup: pages.popup } : undefined,
    options_ui: pages.options ? { page: pages.options, open_in_tab: true } : undefined,
    chrome_url_overrides: pages.newTab ? { newtab: pages.newTab } : undefined,
    devtools_page: files.devtools,
    permissions: [...(options.permissions ?? [])],
    host_permissions: [...(options.hostPermissions ?? [])],
    content_scripts: contentScripts(files),
  })
  return [OWN[browser](files), options.manifest, options[browser]].reduce<ManifestMembers>(
    (all, own) => merge(all, own),
    shared,
  )
}

/** One to four whole numbers up to 65535, none with a zero in front, and not all of them zero. */
function isVersion(version: unknown): boolean {
  if (typeof version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(version)) return false
  const parts = version.split('.')
  return (
    parts.every((p) => String(Number(p)) === p && Number(p) <= 65_535) &&
    parts.some((p) => p !== '0')
  )
}

const length = (value: unknown): number => (typeof value === 'string' ? value.length : 0)

/** Stops the build where the browser would refuse the extension. */
export function checkManifest(browser: ExtensionBrowser, manifest: ManifestMembers): void {
  if (!length(manifest.name))
    throw new Error(
      'fyrqo/extension: an extension needs a name: `name` in package.json, or `manifest: { name }` in `extension()`.',
    )
  if (!isVersion(manifest.version))
    throw new Error(
      `fyrqo/extension: ${browser} takes a version of one to four numbers up to 65535 with dots between them, not ${JSON.stringify(manifest.version ?? null)}. Set \`version\` in package.json, or \`manifest: { version }\` in \`extension()\`.`,
    )
}

/** What a store or a browser asks for that only the developer can say: told, never made up. */
export function manifestNotes(browser: ExtensionBrowser, manifest: ManifestMembers): string[] {
  const notes: string[] = []
  const over = (name: string, max: number): void => {
    const size = length(manifest[name])
    if (size > max) notes.push(`\`${name}\` has ${size} characters; the browsers take ${max}`)
  }
  over('name', EXTENSION_NAME_MAX)
  over('description', EXTENSION_DESCRIPTION_MAX)
  if (!isRecord(manifest.icons))
    notes.push('no icons: set `icon` in fyrqo.config.ts, the stores ask for one')
  if (browser !== 'firefox') return notes
  const settings = manifest.browser_specific_settings
  const gecko = isRecord(settings) && isRecord(settings.gecko) ? settings.gecko : {}
  const missing = ['id', 'data_collection_permissions'].filter((name) => !(name in gecko))
  if (missing.length > 0)
    notes.push(
      `Mozilla signs no new extension without ${missing.map((m) => `\`${m}\``).join(' and ')} in \`firefox: { browser_specific_settings: { gecko: { … } } }\`${missing.includes('data_collection_permissions') ? ". What data the extension collects is your statement to its users, so it is not filled in (`{ required: ['none'] }` says none)" : ''}`,
    )
  return notes
}
