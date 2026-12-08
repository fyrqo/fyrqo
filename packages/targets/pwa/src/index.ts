/**
 * Planned API (phase 3), see ./README.md. Not implemented yet: importing this throws so nobody ships it
 * by accident.
 */
export interface PwaOptions {
  name: string
  shortName?: string
  themeColor?: string
  backgroundColor?: string
  /** Icons; defaults to the app's favicon rendered at 192 and 512 px. */
  icons?: { src: string; sizes: string; type?: string }[]
  /** Precache hashed `/_fyrqo/*` assets and these routes; network-first for HTML. */
  offline?: { routes?: string[] }
}

export function pwa(_options: PwaOptions): never {
  throw new Error(
    '@fyrqo/target-pwa is planned for phase 3 and not implemented yet. See ROADMAP.md.',
  )
}
