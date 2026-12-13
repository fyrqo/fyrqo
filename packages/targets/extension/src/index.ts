/** Planned API (phase 3), see ./README.md. */
export interface ExtensionOptions {
  /** Browsers to emit manifests for. */
  browsers?: ('chrome' | 'firefox' | 'edge' | 'safari')[]
  manifest: {
    name: string
    version: string
    description?: string
    permissions?: string[]
    host_permissions?: string[]
  }
  /** Route files rendered to static pages, e.g. `{ popup: 'src/routes/popup/+page.tsx' }`. */
  pages?: Partial<Record<'popup' | 'options' | 'sidePanel' | 'newTab', string>>
  /** Script entries. */
  scripts?: { background?: string; content?: { matches: string[]; js: string }[] }
}

export function extension(_options: ExtensionOptions): never {
  throw new Error(
    '@fyrqo/target-extension is planned for phase 3 and not implemented yet. See https://www.fyrqo.com/docs/roadmap.',
  )
}
