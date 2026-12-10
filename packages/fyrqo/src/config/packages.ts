/**
 * Packages that belong to an external tool or to an optional feature (RFC 0013). `fyrqo` lists none of them in its
 * package.json, not even as optional peers: an app installs the ones its features use, with the command below
 * (which the docs and `fyrqo add <feature>` show too), and a feature that finds one missing fails with that command.
 */

/** A feature's packages, and where its docs say how to install them. */
export interface FeaturePackages {
  /** What needs them, as an error message starts (`<Image>`). */
  feature: string
  /** What they are, in a few words. */
  what: string
  packages: readonly string[]
  /** Docs page and anchor under https://www.fyrqo.com/docs/. */
  docs: string
}

export const FEATURE_PACKAGES = {
  images: {
    feature: '`<Image>`',
    what: 'the image codecs',
    packages: [
      '@jsquash/avif',
      '@jsquash/jpeg',
      '@jsquash/oxipng',
      '@jsquash/png',
      '@jsquash/resize',
      '@jsquash/webp',
    ],
    docs: 'images#install',
  },
  icons: {
    feature: 'Drawing app icons from an SVG',
    what: 'resvg',
    packages: ['@resvg/resvg-wasm'],
    docs: 'pwa#install',
  },
  og: {
    feature: 'Drawing link preview images (`og`)',
    what: 'satori, resvg and the Inter font',
    packages: ['satori', '@resvg/resvg-wasm', '@fontsource/inter'],
    docs: 'head-seo#link-preview-images',
  },
  cloudflare: {
    feature: 'The Cloudflare adapter',
    what: 'Wrangler and the Workers types',
    packages: ['wrangler', '@cloudflare/workers-types'],
    docs: 'cloudflare#setup',
  },
  tauri: {
    feature: '`fyrqo/tauri/client`',
    what: "Tauri's JavaScript API",
    packages: ['@tauri-apps/api'],
    docs: 'apps#install',
  },
} as const satisfies Record<string, FeaturePackages>

export type Feature = keyof typeof FEATURE_PACKAGES

/** Whether `name` is a feature with packages of its own (`fyrqo add <feature>`). */
export const isFeature = (name: string): name is Feature => Object.hasOwn(FEATURE_PACKAGES, name)

/** The command that installs a feature's packages into the app: `bun add -d …`, no versions (the app picks them). */
export const installCommand = (feature: Feature): string =>
  `bun add -d ${FEATURE_PACKAGES[feature].packages.join(' ')}`

/** The docs section that tells how to install a feature's packages. */
export const installDocs = (feature: Feature): string =>
  `https://www.fyrqo.com/docs/${FEATURE_PACKAGES[feature].docs}`

/** The error a feature fails with when some of its packages (`missing`) are not installed. */
export function missingPackages(feature: Feature, missing: readonly string[]): string {
  const f = FEATURE_PACKAGES[feature]
  return `${f.feature} needs ${f.what}, which the app installs itself: \`${installCommand(feature)}\` (${installDocs(feature)}). Not installed: ${missing.join(', ')}.`
}
